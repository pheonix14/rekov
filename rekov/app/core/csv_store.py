"""
rekov/app/core/csv_store.py
===========================
Thread-safe Pure-CSV Relational Store with an ORM-compatible session/query API.
Stores every table as an atomic UTF-8 `.csv` file with zero SQLite dependencies.
"""

from __future__ import annotations

import csv
import os
import re
import threading
import time
from datetime import datetime
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple, Type


_GLOBAL_TABLE_LOCKS: Dict[str, threading.RLock] = {}
_GLOBAL_LOCKS_GUARD = threading.Lock()
_TABLE_CACHE: Dict[str, Tuple[Tuple[int, int], List[Dict[str, Any]]]] = {}
_ID_SEQ_CACHE: Dict[str, int] = {}


def _get_table_lock(csv_path: str) -> threading.RLock:
    norm = os.path.abspath(csv_path)
    with _GLOBAL_LOCKS_GUARD:
        lk = _GLOBAL_TABLE_LOCKS.get(norm)
        if lk is None:
            lk = threading.RLock()
            _GLOBAL_TABLE_LOCKS[norm] = lk
        return lk


def _parse_bool(raw: Any, default: bool = False) -> bool:
    if isinstance(raw, bool):
        return raw
    if raw is None:
        return default
    s = str(raw).strip().lower()
    if s in ("1", "true", "yes", "on"):
        return True
    if s in ("0", "false", "no", "off"):
        return False
    return default


def _parse_dt(raw: Any) -> Optional[datetime]:
    if raw is None:
        return None
    if isinstance(raw, datetime):
        return raw.replace(tzinfo=None) if raw.tzinfo else raw
    s = str(raw).strip()
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).replace(tzinfo=None)
    except Exception:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt)
        except Exception:
            continue
    return None


def _serialize_val(val: Any, col_type: type) -> str:
    if val is None:
        return ""
    if col_type is bool:
        return "1" if _parse_bool(val) else "0"
    if col_type is datetime:
        dt = _parse_dt(val)
        return dt.isoformat() if dt else str(val)
    if col_type is int:
        try:
            return str(int(val))
        except Exception:
            return ""
    if col_type is float:
        try:
            return str(float(val))
        except Exception:
            return ""
    return str(val)


def _deserialize_val(raw: Any, col: "CsvColumn") -> Any:
    if raw is None or (isinstance(raw, str) and raw == ""):
        if col.col_type is bool and not col.nullable:
            return bool(col.default() if callable(col.default) else col.default)
        if not col.nullable and col.col_type is str:
            return col.default() if callable(col.default) else (col.default or "")
        return None
    if col.col_type is int:
        try:
            return int(float(raw))
        except Exception:
            return None if col.nullable else 0
    if col.col_type is float:
        try:
            return float(raw)
        except Exception:
            return None if col.nullable else 0.0
    if col.col_type is bool:
        return _parse_bool(raw, default=False)
    if col.col_type is datetime:
        return _parse_dt(raw)
    return str(raw)


def _sql_like_to_regex(pattern: str, ignore_case: bool) -> re.Pattern:
    parts: List[str] = ["^"]
    for ch in str(pattern or ""):
        if ch == "%":
            parts.append(".*")
        elif ch == "_":
            parts.append(".")
        else:
            parts.append(re.escape(ch))
    parts.append("$")
    flags = re.DOTALL | (re.IGNORECASE if ignore_case else 0)
    return re.compile("".join(parts), flags)


def _norm_compare(lhs: Any, rhs: Any) -> Tuple[Any, Any]:
    if isinstance(lhs, datetime) and isinstance(rhs, str):
        return lhs, _parse_dt(rhs)
    if isinstance(rhs, datetime) and isinstance(lhs, str):
        return _parse_dt(lhs), rhs
    return lhs, rhs


class CsvFilterExpr:
    """Composable predicate tree mirroring SQLAlchemy binary/logical column filters."""

    def __init__(self, predicate: Callable[[Dict[str, Any]], bool]):
        self.predicate = predicate

    def __call__(self, row: Dict[str, Any]) -> bool:
        return bool(self.predicate(row))

    def __and__(self, other: "CsvFilterExpr") -> "CsvFilterExpr":
        return CsvFilterExpr(lambda r: self(r) and other(r))

    def __or__(self, other: "CsvFilterExpr") -> "CsvFilterExpr":
        return CsvFilterExpr(lambda r: self(r) or other(r))

    def __invert__(self) -> "CsvFilterExpr":
        return CsvFilterExpr(lambda r: not self(r))


class CsvOrderExpr:
    """Sort specification for `order_by`."""

    def __init__(self, field_name: str, descending: bool = False):
        self.field_name = field_name
        self.descending = descending


def asc(col_or_expr: Any) -> CsvOrderExpr:
    if isinstance(col_or_expr, CsvOrderExpr):
        return CsvOrderExpr(col_or_expr.field_name, descending=False)
    return CsvOrderExpr(col_or_expr.name, descending=False)


def desc(col_or_expr: Any) -> CsvOrderExpr:
    if isinstance(col_or_expr, CsvOrderExpr):
        return CsvOrderExpr(col_or_expr.field_name, descending=True)
    return CsvOrderExpr(col_or_expr.name, descending=True)


class CsvColumn:
    """Typed column descriptor supporting class-level filter expressions and instance attribute access."""

    def __init__(
        self,
        col_type: type = str,
        *,
        primary_key: bool = False,
        unique: bool = False,
        nullable: bool = True,
        default: Any = None,
        onupdate: Optional[Callable[[], Any]] = None,
    ):
        self.col_type = col_type
        self.primary_key = primary_key
        self.unique = unique
        self.nullable = nullable
        self.default = default
        self.onupdate = onupdate
        self.name: str = ""

    def __set_name__(self, owner: type, name: str) -> None:
        self.name = name

    def __get__(self, instance: Any, owner: type = None) -> Any:
        if instance is None:
            return self
        return instance.__dict__.get(self.name)

    def __set__(self, instance: Any, value: Any) -> None:
        if value is not None:
            if self.col_type is datetime and isinstance(value, str):
                value = _parse_dt(value)
            elif self.col_type is bool and not isinstance(value, bool):
                value = _parse_bool(value)
        instance.__dict__[self.name] = value
        instance.__dict__["_dirty"] = True

    def make_default(self) -> Any:
        if callable(self.default):
            return self.default()
        if isinstance(self.default, (list, dict)):
            return self.default.copy()
        return self.default

    # Expression operators (class-level)
    def __eq__(self, other: Any) -> CsvFilterExpr:  # type: ignore[override]
        col = self.name
        if other is None:
            return CsvFilterExpr(lambda r: r.get(col) is None or r.get(col) == "")
        if self.col_type is bool:
            target = _parse_bool(other)
            return CsvFilterExpr(lambda r: _parse_bool(r.get(col), default=False) == target)
        return CsvFilterExpr(lambda r: _norm_compare(r.get(col), other)[0] == _norm_compare(r.get(col), other)[1])

    def __ne__(self, other: Any) -> CsvFilterExpr:  # type: ignore[override]
        eq_expr = self.__eq__(other)
        return ~eq_expr

    def __lt__(self, other: Any) -> CsvFilterExpr:
        col = self.name
        return CsvFilterExpr(
            lambda r: r.get(col) is not None and _norm_compare(r.get(col), other)[1] is not None and _norm_compare(r.get(col), other)[0] < _norm_compare(r.get(col), other)[1]
        )

    def __le__(self, other: Any) -> CsvFilterExpr:
        col = self.name
        return CsvFilterExpr(
            lambda r: r.get(col) is not None and _norm_compare(r.get(col), other)[1] is not None and _norm_compare(r.get(col), other)[0] <= _norm_compare(r.get(col), other)[1]
        )

    def __gt__(self, other: Any) -> CsvFilterExpr:
        col = self.name
        return CsvFilterExpr(
            lambda r: r.get(col) is not None and _norm_compare(r.get(col), other)[1] is not None and _norm_compare(r.get(col), other)[0] > _norm_compare(r.get(col), other)[1]
        )

    def __ge__(self, other: Any) -> CsvFilterExpr:
        col = self.name
        return CsvFilterExpr(
            lambda r: r.get(col) is not None and _norm_compare(r.get(col), other)[1] is not None and _norm_compare(r.get(col), other)[0] >= _norm_compare(r.get(col), other)[1]
        )

    def in_(self, values: Iterable[Any]) -> CsvFilterExpr:
        col = self.name
        allowed = set(values or [])
        return CsvFilterExpr(lambda r: r.get(col) in allowed)

    def like(self, pattern: str) -> CsvFilterExpr:
        col = self.name
        rx = _sql_like_to_regex(pattern, ignore_case=False)
        return CsvFilterExpr(lambda r: bool(r.get(col) is not None and rx.match(str(r.get(col)))))

    def ilike(self, pattern: str) -> CsvFilterExpr:
        col = self.name
        rx = _sql_like_to_regex(pattern, ignore_case=True)
        return CsvFilterExpr(lambda r: bool(r.get(col) is not None and rx.match(str(r.get(col)))))

    def asc(self) -> CsvOrderExpr:
        return CsvOrderExpr(self.name, descending=False)

    def desc(self) -> CsvOrderExpr:
        return CsvOrderExpr(self.name, descending=True)


class CsvModelMeta(type):
    def __new__(mcs, name: str, bases: tuple, namespace: Dict[str, Any]):
        cls = super().__new__(mcs, name, bases, namespace)
        cols: Dict[str, CsvColumn] = {}
        for base in bases:
            cols.update(getattr(base, "_csv_columns", {}))
        for k, v in namespace.items():
            if isinstance(v, CsvColumn):
                v.name = k
                cols[k] = v
        cls._csv_columns = cols
        cls._csv_fieldnames = list(cols.keys())
        return cls


class CsvModelBase(metaclass=CsvModelMeta):
    __tablename__: str = ""
    _csv_columns: Dict[str, CsvColumn] = {}
    _csv_fieldnames: List[str] = []

    def __init__(self, **kwargs: Any):
        for col_name, col in self._csv_columns.items():
            if col_name in kwargs:
                val = kwargs[col_name]
                if col.col_type is datetime and isinstance(val, str):
                    val = _parse_dt(val)
                self.__dict__[col_name] = val
            else:
                self.__dict__[col_name] = col.make_default()
        self.__dict__["_dirty"] = True

    @classmethod
    def _from_raw_dict(cls, raw: Dict[str, Any]) -> "CsvModelBase":
        obj = cls.__new__(cls)
        for col_name, col in cls._csv_columns.items():
            obj.__dict__[col_name] = _deserialize_val(raw.get(col_name), col)
        obj.__dict__["_dirty"] = False
        return obj

    def _to_storage_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        for col_name, col in self._csv_columns.items():
            out[col_name] = self.__dict__.get(col_name)
        return out


class CsvEngine:
    """Minimal CSV engine object compatible with `DATA_DIR` updates and `engine.dispose()`."""

    def __init__(self, data_dir_getter: Callable[[], str]):
        self._data_dir_getter = data_dir_getter

    @property
    def data_dir(self) -> str:
        return self._data_dir_getter()

    def dispose(self) -> None:
        return None


def _csv_path_for(engine: CsvEngine, model_cls: Type[CsvModelBase]) -> str:
    data_dir = engine.data_dir
    os.makedirs(data_dir, exist_ok=True)
    return os.path.join(data_dir, f"{model_cls.__tablename__}.csv")


def _atomic_replace(tmp_path: str, target_path: str) -> None:
    for attempt in range(5):
        try:
            os.replace(tmp_path, target_path)
            return
        except PermissionError:
            if attempt == 4:
                raise
            time.sleep(0.015 * (attempt + 1))


def _ensure_csv_header(csv_path: str, fieldnames: List[str]) -> None:
    if os.path.isfile(csv_path):
        return
    os.makedirs(os.path.dirname(csv_path), exist_ok=True)
    tmp = f"{csv_path}.tmp.{os.getpid()}.{threading.get_ident()}"
    try:
        with open(tmp, "w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=fieldnames)
            writer.writeheader()
            f.flush()
        _atomic_replace(tmp, csv_path)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def _read_table_dicts(engine: CsvEngine, model_cls: Type[CsvModelBase]) -> List[Dict[str, Any]]:
    csv_path = _csv_path_for(engine, model_cls)
    lk = _get_table_lock(csv_path)
    with lk:
        _ensure_csv_header(csv_path, model_cls._csv_fieldnames)
        st = os.stat(csv_path)
        sig = (st.st_mtime_ns, st.st_size)
        cached = _TABLE_CACHE.get(csv_path)
        if cached and cached[0] == sig:
            return [dict(r) for r in cached[1]]

        rows: List[Dict[str, Any]] = []
        max_id = _ID_SEQ_CACHE.get(csv_path, 0)
        with open(csv_path, "r", encoding="utf-8", errors="replace", newline="") as f:
            reader = csv.DictReader(f)
            for raw in reader:
                row_dict: Dict[str, Any] = {}
                for col_name, col in model_cls._csv_columns.items():
                    row_dict[col_name] = _deserialize_val(raw.get(col_name), col)
                rid = row_dict.get("id")
                if isinstance(rid, int) and rid > max_id:
                    max_id = rid
                rows.append(row_dict)
        _ID_SEQ_CACHE[csv_path] = max_id
        _TABLE_CACHE[csv_path] = (sig, [dict(r) for r in rows])
        return rows


def _write_table_dicts(engine: CsvEngine, model_cls: Type[CsvModelBase], rows: List[Dict[str, Any]]) -> None:
    csv_path = _csv_path_for(engine, model_cls)
    lk = _get_table_lock(csv_path)
    with lk:
        os.makedirs(os.path.dirname(csv_path), exist_ok=True)
        fieldnames = model_cls._csv_fieldnames
        tmp = f"{csv_path}.tmp.{os.getpid()}.{threading.get_ident()}"
        max_id = _ID_SEQ_CACHE.get(csv_path, 0)
        normalized_rows: List[Dict[str, Any]] = []
        try:
            with open(tmp, "w", encoding="utf-8", newline="") as f:
                writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
                writer.writeheader()
                for row in rows:
                    if row.get("id") is None:
                        max_id += 1
                        row["id"] = max_id
                    elif isinstance(row.get("id"), int) and row["id"] > max_id:
                        max_id = row["id"]
                    ser = {
                        col_name: _serialize_val(row.get(col_name), col.col_type)
                        for col_name, col in model_cls._csv_columns.items()
                    }
                    writer.writerow(ser)
                    normalized_rows.append(dict(row))
                f.flush()
            _atomic_replace(tmp, csv_path)
        finally:
            if os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
        st = os.stat(csv_path)
        _ID_SEQ_CACHE[csv_path] = max_id
        _TABLE_CACHE[csv_path] = ((st.st_mtime_ns, st.st_size), [dict(r) for r in normalized_rows])


def _sort_dicts(rows: List[Dict[str, Any]], orders: List[CsvOrderExpr]) -> List[Dict[str, Any]]:
    result = list(rows)
    for ord_expr in reversed(orders):
        fname = ord_expr.field_name

        def _key_fn(r: Dict[str, Any], key_name: str = fname, is_desc: bool = ord_expr.descending):
            v = r.get(key_name)
            if v is None:
                return (1, 0)
            if isinstance(v, bool):
                return (0, int(v))
            if isinstance(v, (int, float)):
                return (0, v)
            if isinstance(v, datetime):
                return (0, v.timestamp())
            return (0, str(v))

        # Apply stable sort: keep None at the end for both ASC and DESC cleanly
        non_null = [r for r in result if r.get(fname) is not None]
        nulls = [r for r in result if r.get(fname) is None]
        non_null.sort(key=_key_fn, reverse=ord_expr.descending)
        result = non_null + nulls
    return result


class CsvQuery:
    def __init__(
        self,
        session: "CsvSession",
        model_cls: Type[CsvModelBase],
        projection_col: Optional[str] = None,
    ):
        self._session = session
        self._model_cls = model_cls
        self._projection_col = projection_col
        self._filters: List[CsvFilterExpr] = []
        self._orders: List[CsvOrderExpr] = []
        self._limit: Optional[int] = None

    def filter(self, *exprs: Any) -> "CsvQuery":
        for ex in exprs:
            if ex is not None:
                if callable(ex):
                    self._filters.append(ex if isinstance(ex, CsvFilterExpr) else CsvFilterExpr(ex))
        return self

    def order_by(self, *exprs: Any) -> "CsvOrderExpr | CsvQuery":
        for ex in exprs:
            if ex is None:
                continue
            if isinstance(ex, CsvOrderExpr):
                self._orders.append(ex)
            elif isinstance(ex, CsvColumn):
                self._orders.append(CsvOrderExpr(ex.name, descending=False))
        return self

    def limit(self, n: Optional[int]) -> "CsvQuery":
        self._limit = n
        return self

    def _matched_dicts(self) -> List[Dict[str, Any]]:
        rows = self._session._working_rows(self._model_cls)
        if self._filters:
            rows = [r for r in rows if all(flt(r) for flt in self._filters)]
        if self._orders:
            rows = _sort_dicts(rows, self._orders)
        if self._limit is not None:
            rows = rows[: max(0, int(self._limit))]
        return rows

    def all(self) -> List[Any]:
        matched = self._matched_dicts()
        if self._projection_col:
            return [(r.get(self._projection_col),) for r in matched]
        return [self._session._bind_instance(self._model_cls, r) for r in matched]

    def __iter__(self):
        return iter(self.all())

    def first(self) -> Any:
        matched = self._matched_dicts()
        if not matched:
            return None
        if self._projection_col:
            return (matched[0].get(self._projection_col),)
        return self._session._bind_instance(self._model_cls, matched[0])

    def one(self) -> Any:
        matched = self._matched_dicts()
        if len(matched) != 1:
            raise ValueError(f"Expected 1 row in {self._model_cls.__tablename__}, found {len(matched)}")
        if self._projection_col:
            return (matched[0].get(self._projection_col),)
        return self._session._bind_instance(self._model_cls, matched[0])

    def count(self) -> int:
        return len(self._matched_dicts())

    def delete(self, synchronize_session: Any = None) -> int:
        rows = _read_table_dicts(self._session._engine, self._model_cls)
        if not self._filters:
            deleted = len(rows)
            _write_table_dicts(self._session._engine, self._model_cls, [])
            self._session._invalidate_model(self._model_cls)
            return deleted
        kept: List[Dict[str, Any]] = []
        deleted = 0
        for r in rows:
            if all(flt(r) for flt in self._filters):
                deleted += 1
            else:
                kept.append(r)
        if deleted:
            _write_table_dicts(self._session._engine, self._model_cls, kept)
            self._session._invalidate_model(self._model_cls)
        return deleted


class CsvSession:
    """Unit-of-work CSV session supporting `query`, `add`, `commit`, `refresh`, `rollback`, `expire_all`, `close`."""

    def __init__(self, engine: CsvEngine):
        self._engine = engine
        self._identity_map: Dict[Tuple[type, Any], CsvModelBase] = {}
        self._pending_adds: List[CsvModelBase] = []

    def _invalidate_model(self, model_cls: type) -> None:
        to_del = [k for k in self._identity_map if k[0] is model_cls]
        for k in to_del:
            del self._identity_map[k]
        self._pending_adds = [o for o in self._pending_adds if type(o) is not model_cls]

    def _working_rows(self, model_cls: Type[CsvModelBase]) -> List[Dict[str, Any]]:
        rows = _read_table_dicts(self._engine, model_cls)
        # Overlay live dirty in-session edits onto rows before querying inside uncommitted transactions
        by_id: Dict[Any, CsvModelBase] = {}
        for (m_cls, rid), inst in self._identity_map.items():
            if m_cls is model_cls and rid is not None:
                by_id[rid] = inst
        out: List[Dict[str, Any]] = []
        for r in rows:
            inst = by_id.get(r.get("id"))
            if inst is not None:
                out.append(inst._to_storage_dict())
            else:
                out.append(r)
        for pending in self._pending_adds:
            if type(pending) is model_cls and pending not in by_id.values():
                out.append(pending._to_storage_dict())
        return out

    def _bind_instance(self, model_cls: Type[CsvModelBase], raw_row: Dict[str, Any]) -> CsvModelBase:
        rid = raw_row.get("id")
        key = (model_cls, rid)
        if rid is not None and key in self._identity_map:
            return self._identity_map[key]
        obj = model_cls._from_raw_dict(raw_row)
        if rid is not None:
            self._identity_map[key] = obj
        return obj

    def query(self, target: Any) -> CsvQuery:
        if isinstance(target, CsvColumn):
            owner_cls = self._find_model_for_column(target)
            return CsvQuery(self, owner_cls, projection_col=target.name)
        return CsvQuery(self, target)

    def _find_model_for_column(self, col: CsvColumn) -> Type[CsvModelBase]:
        for sub in CsvModelBase.__subclasses__():
            if getattr(sub, col.name, None) is col:
                return sub
        raise ValueError(f"Unknown CSV column projection: {col.name}")

    def add(self, obj: CsvModelBase) -> None:
        rid = obj.__dict__.get("id")
        if rid is not None:
            self._identity_map[(type(obj), rid)] = obj
        if obj not in self._pending_adds and (rid is None or (type(obj), rid) not in self._identity_map):
            self._pending_adds.append(obj)
        obj.__dict__["_dirty"] = True

    def commit(self) -> None:
        touched_models: Dict[Type[CsvModelBase], List[CsvModelBase]] = {}
        for (m_cls, _), inst in list(self._identity_map.items()):
            if inst.__dict__.get("_dirty"):
                touched_models.setdefault(m_cls, []).append(inst)
        for inst in list(self._pending_adds):
            m_cls = type(inst)
            lst = touched_models.setdefault(m_cls, [])
            if inst not in lst:
                lst.append(inst)

        for m_cls, instances in touched_models.items():
            csv_path = _csv_path_for(self._engine, m_cls)
            lk = _get_table_lock(csv_path)
            with lk:
                rows = _read_table_dicts(self._engine, m_cls)
                unique_cols = [c.name for c in m_cls._csv_columns.values() if c.unique]
                max_id = _ID_SEQ_CACHE.get(csv_path, 0)
                for r in rows:
                    if isinstance(r.get("id"), int) and r["id"] > max_id:
                        max_id = r["id"]

                idx_by_id = {r.get("id"): i for i, r in enumerate(rows) if r.get("id") is not None}

                for inst in instances:
                    for col_name, col in m_cls._csv_columns.items():
                        if col.onupdate and inst.__dict__.get("_dirty"):
                            inst.__dict__[col_name] = col.onupdate()
                    payload = inst._to_storage_dict()
                    rid = payload.get("id")
                    target_idx = idx_by_id.get(rid) if rid is not None else None
                    if target_idx is None:
                        for ucol in unique_cols:
                            uval = payload.get(ucol)
                            if uval:
                                for i, existing in enumerate(rows):
                                    if existing.get(ucol) == uval:
                                        target_idx = i
                                        payload["id"] = existing.get("id")
                                        inst.__dict__["id"] = payload["id"]
                                        break
                            if target_idx is not None:
                                break
                    if target_idx is not None:
                        rows[target_idx] = payload
                    else:
                        if payload.get("id") is None:
                            max_id += 1
                            payload["id"] = max_id
                            inst.__dict__["id"] = max_id
                        rows.append(payload)
                        idx_by_id[payload["id"]] = len(rows) - 1

                    inst.__dict__["_dirty"] = False
                    self._identity_map[(m_cls, inst.__dict__.get("id"))] = inst

                _write_table_dicts(self._engine, m_cls, rows)

        self._pending_adds.clear()

    def refresh(self, obj: CsvModelBase) -> None:
        m_cls = type(obj)
        rows = _read_table_dicts(self._engine, m_cls)
        rid = obj.__dict__.get("id")
        match = next((r for r in rows if rid is not None and r.get("id") == rid), None)
        if match is None:
            for col in m_cls._csv_columns.values():
                if col.unique and obj.__dict__.get(col.name):
                    val = obj.__dict__.get(col.name)
                    match = next((r for r in rows if r.get(col.name) == val), None)
                    if match is not None:
                        break
        if match:
            for col_name in m_cls._csv_columns:
                obj.__dict__[col_name] = match.get(col_name)
            obj.__dict__["_dirty"] = False
            if match.get("id") is not None:
                self._identity_map[(m_cls, match["id"])] = obj

    def rollback(self) -> None:
        self._pending_adds.clear()
        self._identity_map.clear()

    def expire_all(self) -> None:
        dirty_keys = [k for k, v in self._identity_map.items() if not v.__dict__.get("_dirty")]
        for k in dirty_keys:
            del self._identity_map[k]

    def close(self) -> None:
        return None
