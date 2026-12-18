"""Receptionist Operations & Database Control Desk UI builder for rekovMD Gradio."""

from __future__ import annotations

from typing import Any, Dict

import gradio as gr
import pandas as pd

from .. import services


def build_receptionist_desk_ui(session_state: gr.State) -> Dict[str, Any]:
    """Construct Receptionist Desk Gradio tabs and connect live Pure-CSV/Vault services."""
    with gr.Column(visible=False, elem_id="rmd-receptionist-view") as root:
        topbar_html = gr.HTML()
        status_banner = gr.Markdown("Receptionist Control Desk active — Pure-CSV Engine ready.")

        with gr.Tabs():
            with gr.Tab("Overview & Live Queue"):
                bento_html = gr.HTML()
                with gr.Row():
                    scope_radio = gr.Radio(label="Queue Scope", choices=["all", "live"], value="all", scale=1)
                    doc_filter = gr.Dropdown(
                        label="Filter Doctor",
                        choices=[("All Doctors", "ALL")] + services.list_doctor_choices(),
                        value="ALL",
                        scale=2,
                    )
                    status_filter = gr.Dropdown(
                        label="Status",
                        choices=["ALL", "WAITING", "NOW_CALLING", "IN_CONSULTATION", "COMPLETED", "SKIPPED", "SUCCESS", "FAILED", "REJECTED"],
                        value="ALL",
                        scale=1,
                    )
                    search_box = gr.Textbox(label="Search Patient / Token / Phone", placeholder="Name, GEN-101...", scale=2)
                    sync_btn = gr.Button("Sync & Backup CSV", variant="primary", scale=1)

                with gr.Row():
                    with gr.Column(scale=2):
                        queue_df = gr.Dataframe(
                            label="Patient Registration & Sync Queue",
                            interactive=False,
                            show_search="filter",
                            wrap=True,
                        )
                    with gr.Column(scale=1):
                        edit_ticket_id = gr.Dropdown(label="Selected Ticket ID", choices=[], value=None)
                        with gr.Row():
                            status_next = gr.Dropdown(
                                label="Set Status",
                                choices=["WAITING", "NOW_CALLING", "IN_CONSULTATION", "COMPLETED", "SKIPPED", "SUCCESS", "FAILED"],
                                value="COMPLETED",
                            )
                            status_apply_btn = gr.Button("Update Status")
                        edit_name = gr.Textbox(label="Patient Name")
                        edit_phone = gr.Textbox(label="Phone")
                        with gr.Row():
                            edit_age = gr.Textbox(label="Age")
                            edit_gender = gr.Textbox(label="Gender")
                        edit_notes = gr.Textbox(label="Extra Notes", lines=2)
                        save_patient_btn = gr.Button("Save Patient Details", variant="primary")
                        edit_feedback = gr.Markdown()

            with gr.Tab("Ask Assistant & Schema"):
                with gr.Row():
                    with gr.Column(scale=2):
                        rec_chatbot = gr.Chatbot(label="Ask Assistant (Natural-Language Hospital DB Q&A)", height=420, buttons=["copy"])
                        with gr.Row():
                            rec_chat_input = gr.Textbox(
                                label="Query Database",
                                placeholder="Summarize queue, revenue, absent doctors, or backup tables...",
                                scale=4,
                            )
                            rec_chat_send = gr.Button("Ask", variant="primary", scale=1)
                        with gr.Row():
                            rec_q1 = gr.Button("Summarize Whole DB & Queue")
                            rec_q2 = gr.Button("Total Revenue & Fees")
                            rec_q3 = gr.Button("Absent vs Available Doctors")
                    with gr.Column(scale=1):
                        gr.Markdown("### Schema Inspector (`data/backup_offline/`)")
                        schema_df = gr.Dataframe(label="CSV Tables (click row to query)", interactive=False, wrap=True)

            with gr.Tab("RDB Manager"):
                with gr.Row():
                    rdb_file_dd = gr.Dropdown(label="Select CSV Table", choices=services.get_rdb_csv_filenames(), scale=3)
                    rdb_load_btn = gr.Button("Reload CSV", scale=1)
                    rdb_save_btn = gr.Button("Save CSV Edits", variant="primary", scale=1)
                rdb_status = gr.Markdown()
                rdb_df = gr.Dataframe(label="Editable RDB CSV Table", interactive=True, show_search="filter", wrap=True)
                with gr.Accordion("Add New Doctor to Roster", open=False):
                    with gr.Row():
                        new_doc_name = gr.Textbox(label="Doctor Name", placeholder="Dr. Kavita Rao")
                        new_doc_dept = gr.Textbox(label="Department ID", value="dep_gen")
                        new_doc_spec = gr.Textbox(label="Specialty", value="General Medicine")
                        new_doc_room = gr.Textbox(label="Room", value="Room 109")
                        new_doc_fee = gr.Number(label="Fee", value=500.0)
                        new_doc_exp = gr.Number(label="Exp (yrs)", value=5)
                    new_doc_btn = gr.Button("Create Doctor", variant="primary")
                    new_doc_msg = gr.Markdown()

            with gr.Tab("API Vault"):
                gr.Markdown("### Masked Cloud, AI & Messaging Vault\nNon-HF secrets remain masked and cannot be overwritten with blanks.")
                vault_df = gr.Dataframe(
                    label="Configured Vault Keys",
                    headers=["Key ID", "Label", "Group", "Value", "Status"],
                    interactive=False,
                    wrap=True,
                )
                with gr.Row():
                    vault_key_dd = gr.Dropdown(
                        label="Key ID",
                        choices=[r[0] for r in services.get_masked_vault_rows()],
                        value="hf_token",
                        scale=2,
                    )
                    vault_val_input = gr.Textbox(label="New Value / Token", type="password", placeholder="Enter new value or leave blank...", scale=3)
                    vault_save_btn = gr.Button("Save Vault Key", variant="primary", scale=1)
                    vault_refresh_btn = gr.Button("Refresh Vault", scale=1)
                vault_msg = gr.Markdown()

            with gr.Tab("Dept Staff Directory"):
                gr.Markdown("### Seeded Staff Accounts (`rmd_doctor` & `rmd_receptionist`, password hashes omitted)")
                staff_refresh_btn = gr.Button("Refresh Staff Directory")
                with gr.Row():
                    staff_docs_df = gr.Dataframe(label="Doctors (rmd_doctor)", interactive=False, wrap=True)
                    staff_recs_df = gr.Dataframe(label="Receptionists (rmd_receptionist)", interactive=False, wrap=True)
                depts_df = gr.Dataframe(label="Hospital Departments", interactive=False, wrap=True)

            with gr.Tab("Timetables & Roster"):
                timetable_df = gr.Dataframe(label="Doctor Shift Schedules", interactive=False, wrap=True)
                with gr.Row():
                    tt_doc_dd = gr.Dropdown(label="Doctor", choices=services.list_doctor_choices(), scale=2)
                    tt_shift_in = gr.Textbox(label="Shift Schedule", placeholder="09:00 AM - 05:00 PM", scale=3)
                    tt_save_btn = gr.Button("Save Shift", variant="primary", scale=1)
                tt_msg = gr.Markdown()

            with gr.Tab("Chat Bots (WA / TG)"):
                with gr.Row():
                    bot_plat_radio = gr.Radio(label="Platform", choices=["all", "whatsapp", "telegram"], value="all", scale=2)
                    bot_refresh_btn = gr.Button("Refresh Registrations", scale=1)
                bot_df = gr.Dataframe(label="Omnichannel Bot Sessions", interactive=False, show_search="filter", wrap=True)
                with gr.Row():
                    bot_plat_in = gr.Dropdown(label="Platform", choices=["whatsapp", "telegram"], value="whatsapp")
                    bot_chat_in = gr.Textbox(label="Chat ID")
                    bot_ticket_in = gr.Textbox(label="Ticket ID (optional)")
                    bot_resend_btn = gr.Button("Resend PDF", variant="primary")
                    bot_reset_btn = gr.Button("Reset Session")
                bot_msg = gr.Markdown()

            with gr.Tab("QR Scanner"):
                with gr.Row():
                    rec_qr_img = gr.Image(label="Scan Patient Receipt QR", sources=["upload", "webcam", "clipboard"], type="pil")
                    with gr.Column():
                        rec_qr_txt = gr.Textbox(label="Or Enter Ticket ID / Token / QR URL", placeholder="GEN-101")
                        rec_qr_btn = gr.Button("Decode & Summarize", variant="primary")
                        rec_qr_out = gr.Markdown()

            with gr.Tab("File Manager"):
                with gr.Row():
                    files_refresh_btn = gr.Button("Refresh Files")
                    files_export_btn = gr.Button("+ Export Shift Report CSV", variant="primary")
                files_msg = gr.Markdown()
                files_df = gr.Dataframe(label="data/receptionist/ Files", interactive=False, wrap=True)
                with gr.Row():
                    files_pick_dd = gr.Dropdown(label="Preview File", choices=[], scale=3)
                    files_preview_btn = gr.Button("Load Preview", scale=1)
                file_preview_code = gr.Code(label="File Preview", language=None)

            with gr.Tab("Offline Backup & Audit"):
                with gr.Row():
                    backup_trigger_btn = gr.Button("Trigger CSV Backup & Sync", variant="primary")
                    audit_refresh_btn = gr.Button("Refresh Audit Logs")
                backup_status_md = gr.Markdown()
                backup_df = gr.Dataframe(label="Consolidated Backup Tables (data/backup_offline/)", interactive=False, wrap=True)
                with gr.Row():
                    audit_search_in = gr.Textbox(label="Filter Audit Logs", placeholder="action, actor, ticket...", scale=3)
                    audit_note_in = gr.Textbox(label="Add Desk Audit Note", placeholder="Shift handoff note...", scale=3)
                    audit_note_btn = gr.Button("Log Note", variant="primary", scale=1)
                audit_df = gr.Dataframe(label="Desk Audit Log", interactive=False, wrap=True)

    def _hydrate_receptionist(q: str, scope: str, doc_flt: str, stat_flt: str, session: Dict[str, Any] | None):
        ok, _ = services.require_receptionist_session(session)
        if not ok:
            return (
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                pd.DataFrame(columns=["Key ID", "Label", "Group", "Value", "Status"]),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
                gr.update(),
            )
        staff_name = str((session or {}).get("user_name") or "Receptionist Desk")
        snap = services.get_receptionist_workspace(q, scope, doc_flt, stat_flt, staff_name)
        doc_staff, rec_staff, dept_df = services.get_staff_directory_tables()
        vault_rows = services.get_masked_vault_rows(session, require_auth=True)
        vault_df_val = pd.DataFrame(vault_rows, columns=["Key ID", "Label", "Group", "Value", "Status"])
        files_df_val, file_paths = services.list_receptionist_files_df()
        _, schema_df_val = services.receptionist_ask_assistant_chat("", [], True)
        csv_names = services.get_rdb_csv_filenames()
        first_csv = csv_names[0] if csv_names else None
        rdb_df_val = services.load_rdb_csv_dataframe(first_csv) if first_csv else pd.DataFrame()
        return (
            snap["topbar_html"],
            snap["bento_html"],
            snap["queue_df"],
            gr.update(choices=snap["ticket_choices"], value=snap["ticket_choices"][0][1] if snap["ticket_choices"] else None),
            schema_df_val,
            gr.update(choices=csv_names, value=first_csv),
            rdb_df_val,
            vault_df_val,
            doc_staff,
            rec_staff,
            dept_df,
            services.get_timetables_df(),
            services.get_bot_registrations_df("all"),
            files_df_val,
            gr.update(choices=file_paths, value=file_paths[0] if file_paths else None),
            services.get_backup_tables_df(),
            services.get_audit_logs_df(""),
        )

    hydration_outputs = [
        topbar_html,
        bento_html,
        queue_df,
        edit_ticket_id,
        schema_df,
        rdb_file_dd,
        rdb_df,
        vault_df,
        staff_docs_df,
        staff_recs_df,
        depts_df,
        timetable_df,
        bot_df,
        files_df,
        files_pick_dd,
        backup_df,
        audit_df,
    ]

    def _refresh_queue_only(q: str, scope: str, doc_flt: str, stat_flt: str, session: Dict[str, Any] | None):
        ok, _ = services.require_receptionist_session(session)
        if not ok:
            return gr.update(), gr.update(), gr.update(), gr.update()
        staff_name = str((session or {}).get("user_name") or "Receptionist Desk")
        snap = services.get_receptionist_workspace(q, scope, doc_flt, stat_flt, staff_name)
        return (
            snap["topbar_html"],
            snap["bento_html"],
            snap["queue_df"],
            gr.update(choices=snap["ticket_choices"]),
        )

    for ctrl in (scope_radio, doc_filter, status_filter):
        ctrl.change(_refresh_queue_only, inputs=[search_box, scope_radio, doc_filter, status_filter, session_state], outputs=[topbar_html, bento_html, queue_df, edit_ticket_id])
    search_box.submit(_refresh_queue_only, inputs=[search_box, scope_radio, doc_filter, status_filter, session_state], outputs=[topbar_html, bento_html, queue_df, edit_ticket_id])

    def _on_sync_all(q: str, scope: str, doc_flt: str, stat_flt: str, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return (err, *([gr.update()] * len(hydration_outputs)))
        summary = services.trigger_sync_and_backup()
        return (summary, *_hydrate_receptionist(q, scope, doc_flt, stat_flt, session))

    sync_btn.click(_on_sync_all, inputs=[search_box, scope_radio, doc_filter, status_filter, session_state], outputs=[status_banner, *hydration_outputs])

    def _on_queue_select(df: pd.DataFrame, session: Dict[str, Any] | None, evt: gr.SelectData):
        ok, _ = services.require_receptionist_session(session)
        if not ok or not isinstance(df, pd.DataFrame) or evt is None:
            return gr.update(), gr.update(), gr.update(), gr.update(), gr.update(), gr.update()
        idx = evt.index[0] if isinstance(evt.index, (list, tuple)) else int(evt.index)
        if 0 <= idx < len(df):
            r = df.iloc[idx]
            tid = str(r.get("Ticket ID") or "").strip()
            return services.get_ticket_edit_fields(tid)
        return gr.update(), gr.update(), gr.update(), gr.update(), gr.update(), gr.update()

    queue_df.select(_on_queue_select, inputs=[queue_df, session_state], outputs=[edit_ticket_id, edit_name, edit_phone, edit_age, edit_gender, edit_notes])

    def _on_status_apply(tid: str | None, st: str, q: str, sc: str, df_: str, sf_: str, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err, gr.update(), gr.update(), gr.update(), gr.update()
        return (services.receptionist_update_status(tid or "", st), *_refresh_queue_only(q, sc, df_, sf_, session))

    status_apply_btn.click(
        _on_status_apply,
        inputs=[edit_ticket_id, status_next, search_box, scope_radio, doc_filter, status_filter, session_state],
        outputs=[edit_feedback, topbar_html, bento_html, queue_df, edit_ticket_id],
    )

    def _on_save_patient(tid: str | None, nm: str, ph: str, ag: str, gn: str, nt: str, q: str, sc: str, df_: str, sf_: str, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err, gr.update(), gr.update(), gr.update(), gr.update()
        return (
            services.receptionist_edit_patient(tid or "", nm, ph, ag, gn, nt),
            *_refresh_queue_only(q, sc, df_, sf_, session),
        )

    save_patient_btn.click(
        _on_save_patient,
        inputs=[edit_ticket_id, edit_name, edit_phone, edit_age, edit_gender, edit_notes, search_box, scope_radio, doc_filter, status_filter, session_state],
        outputs=[edit_feedback, topbar_html, bento_html, queue_df, edit_ticket_id],
    )

    def _on_rec_chat(q: str, hist: list, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return list(hist or []) + [{"role": "assistant", "content": err}], gr.update(), ""
        nh, sdf = services.receptionist_ask_assistant_chat(q, hist, use_qwen=True)
        return nh, sdf, ""

    def _on_rec_quick(prompt: str, hist: list, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return list(hist or []) + [{"role": "assistant", "content": err}], gr.update()
        return services.receptionist_ask_assistant_chat(prompt, hist, use_qwen=True)

    rec_chat_send.click(_on_rec_chat, inputs=[rec_chat_input, rec_chatbot, session_state], outputs=[rec_chatbot, schema_df, rec_chat_input])
    rec_chat_input.submit(_on_rec_chat, inputs=[rec_chat_input, rec_chatbot, session_state], outputs=[rec_chatbot, schema_df, rec_chat_input])
    rec_q1.click(lambda h, s: _on_rec_quick("Summarize the entire hospital database and live queue status.", h, s), inputs=[rec_chatbot, session_state], outputs=[rec_chatbot, schema_df])
    rec_q2.click(lambda h, s: _on_rec_quick("What is total revenue and consultation fees billed?", h, s), inputs=[rec_chatbot, session_state], outputs=[rec_chatbot, schema_df])
    rec_q3.click(lambda h, s: _on_rec_quick("Which doctors are currently absent or available?", h, s), inputs=[rec_chatbot, session_state], outputs=[rec_chatbot, schema_df])

    def _on_schema_select(df: pd.DataFrame, hist: list, session: Dict[str, Any] | None, evt: gr.SelectData):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return list(hist or []) + [{"role": "assistant", "content": err}], df
        if isinstance(df, pd.DataFrame) and evt is not None:
            idx = evt.index[0] if isinstance(evt.index, (list, tuple)) else int(evt.index)
            if 0 <= idx < len(df):
                tbl = str(df.iloc[idx].get("Backup Table", ""))
                if tbl:
                    return services.receptionist_ask_assistant_chat(f"Summarize table {tbl}", hist, use_qwen=True)
        return hist, df

    schema_df.select(_on_schema_select, inputs=[schema_df, rec_chatbot, session_state], outputs=[rec_chatbot, schema_df])

    def _on_rdb_load(fname: str | None, session: Dict[str, Any] | None):
        ok, _ = services.require_receptionist_session(session)
        if not ok:
            return gr.update()
        return services.load_rdb_csv_dataframe(fname or "")

    def _on_rdb_save(fname: str | None, df: pd.DataFrame, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err
        return services.save_rdb_csv_dataframe(fname or "", df)

    def _on_add_doc(nm: str, dp: str, sp: str, rm: str, fee: float, exp: float, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err, gr.update(), gr.update(), gr.update()
        msg = services.add_rdb_doctor_action(nm, dp, sp, rm, fee, int(exp or 5))
        doc_choices = services.list_doctor_choices()
        return (
            msg,
            gr.update(choices=[("All Doctors", "ALL")] + doc_choices),
            gr.update(choices=doc_choices),
            services.get_timetables_df(),
        )

    rdb_file_dd.change(_on_rdb_load, inputs=[rdb_file_dd, session_state], outputs=[rdb_df])
    rdb_load_btn.click(_on_rdb_load, inputs=[rdb_file_dd, session_state], outputs=[rdb_df])
    rdb_save_btn.click(_on_rdb_save, inputs=[rdb_file_dd, rdb_df, session_state], outputs=[rdb_status])
    new_doc_btn.click(
        _on_add_doc,
        inputs=[new_doc_name, new_doc_dept, new_doc_spec, new_doc_room, new_doc_fee, new_doc_exp, session_state],
        outputs=[new_doc_msg, doc_filter, tt_doc_dd, timetable_df],
    )

    def _on_vault_refresh(session: Dict[str, Any] | None):
        ok, _ = services.require_receptionist_session(session)
        if not ok:
            return pd.DataFrame(columns=["Key ID", "Label", "Group", "Value", "Status"])
        return pd.DataFrame(services.get_masked_vault_rows(session, require_auth=True), columns=["Key ID", "Label", "Group", "Value", "Status"])

    vault_save_btn.click(services.save_vault_key_action, inputs=[session_state, vault_key_dd, vault_val_input], outputs=[vault_msg, vault_df])
    vault_refresh_btn.click(_on_vault_refresh, inputs=[session_state], outputs=[vault_df])

    def _on_staff_refresh(session: Dict[str, Any] | None):
        ok, _ = services.require_receptionist_session(session)
        if not ok:
            return gr.update(), gr.update(), gr.update()
        return services.get_staff_directory_tables()

    def _on_tt_save(doc_id: str | None, shift: str, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err, gr.update()
        return services.save_doctor_timetable_action(doc_id or "", shift)

    staff_refresh_btn.click(_on_staff_refresh, inputs=[session_state], outputs=[staff_docs_df, staff_recs_df, depts_df])
    tt_save_btn.click(_on_tt_save, inputs=[tt_doc_dd, tt_shift_in, session_state], outputs=[tt_msg, timetable_df])

    def _on_bot_refresh(plat: str, session: Dict[str, Any] | None):
        ok, _ = services.require_receptionist_session(session)
        if not ok:
            return gr.update()
        return services.get_bot_registrations_df(plat)

    def _on_bot_resend(plat: str, cid: str, tid: str, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err
        return services.bot_resend_pdf_action(plat, cid, tid)

    def _on_bot_reset(plat: str, cid: str, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err, gr.update()
        return services.bot_reset_action(plat, cid)

    bot_plat_radio.change(_on_bot_refresh, inputs=[bot_plat_radio, session_state], outputs=[bot_df])
    bot_refresh_btn.click(_on_bot_refresh, inputs=[bot_plat_radio, session_state], outputs=[bot_df])
    bot_resend_btn.click(_on_bot_resend, inputs=[bot_plat_in, bot_chat_in, bot_ticket_in, session_state], outputs=[bot_msg])
    bot_reset_btn.click(_on_bot_reset, inputs=[bot_plat_in, bot_chat_in, session_state], outputs=[bot_msg, bot_df])

    def _on_rec_qr(txt: str, img: Any, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err
        return services.decode_qr_for_receptionist(txt, img)

    rec_qr_btn.click(_on_rec_qr, inputs=[rec_qr_txt, rec_qr_img, session_state], outputs=[rec_qr_out])

    def _on_refresh_files(session: Dict[str, Any] | None):
        ok, _ = services.require_receptionist_session(session)
        if not ok:
            return gr.update(), gr.update()
        df, choices = services.list_receptionist_files_df()
        return df, gr.update(choices=choices)

    def _on_export_files(session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err, gr.update(), gr.update()
        msg, df, choices = services.export_shift_report_action()
        return msg, df, gr.update(choices=choices)

    def _on_preview_file(rel: str | None, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err
        return services.preview_receptionist_file_text(rel or "")

    files_refresh_btn.click(_on_refresh_files, inputs=[session_state], outputs=[files_df, files_pick_dd])
    files_export_btn.click(_on_export_files, inputs=[session_state], outputs=[files_msg, files_df, files_pick_dd])
    files_preview_btn.click(_on_preview_file, inputs=[files_pick_dd, session_state], outputs=[file_preview_code])

    def _on_backup_trigger(session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err, gr.update()
        return services.trigger_sync_and_backup(), services.get_backup_tables_df()

    def _on_audit_refresh(search: str, session: Dict[str, Any] | None):
        ok, _ = services.require_receptionist_session(session)
        if not ok:
            return gr.update()
        return services.get_audit_logs_df(search)

    def _on_audit_note(note: str, session: Dict[str, Any] | None):
        ok, err = services.require_receptionist_session(session)
        if not ok:
            return err, gr.update()
        return services.add_audit_note_action(note)

    backup_trigger_btn.click(_on_backup_trigger, inputs=[session_state], outputs=[backup_status_md, backup_df])
    audit_refresh_btn.click(_on_audit_refresh, inputs=[audit_search_in, session_state], outputs=[audit_df])
    audit_search_in.submit(_on_audit_refresh, inputs=[audit_search_in, session_state], outputs=[audit_df])
    audit_note_btn.click(_on_audit_note, inputs=[audit_note_in, session_state], outputs=[backup_status_md, audit_df])

    clear_hydration_values = [
        "",
        "",
        pd.DataFrame(columns=["Ticket ID", "Token", "Patient", "Phone", "Department", "Doctor", "Status", "Fee"]),
        gr.update(choices=[], value=None),
        pd.DataFrame(columns=["Backup Table", "Rows", "Bytes"]),
        gr.update(value=None),
        pd.DataFrame(),
        pd.DataFrame(columns=["Key ID", "Label", "Group", "Value", "Status"]),
        pd.DataFrame(columns=["Doctor ID", "Name", "Department", "Username", "Room", "Active"]),
        pd.DataFrame(columns=["Staff ID", "Name", "Desk", "Username", "Active"]),
        pd.DataFrame(columns=["Dept ID", "Department", "Code", "Wait (min)", "Doctors"]),
        pd.DataFrame(columns=["Doctor ID", "Name", "Room", "Shift Schedule", "Status"]),
        pd.DataFrame(columns=["Platform", "Chat ID", "Patient", "Phone", "Stage", "Token", "Ticket ID", "PDF Sent"]),
        pd.DataFrame(columns=["Path", "Name", "Category", "Size", "Modified"]),
        gr.update(choices=[], value=None),
        pd.DataFrame(columns=["Table", "Rows", "Size KB"]),
        pd.DataFrame(columns=["Timestamp", "Actor", "Action", "Entity", "Details"]),
    ]

    extra_clear_outputs = [
        status_banner,
        scope_radio,
        doc_filter,
        status_filter,
        search_box,
        status_next,
        edit_name,
        edit_phone,
        edit_age,
        edit_gender,
        edit_notes,
        edit_feedback,
        rec_chatbot,
        rec_chat_input,
        rdb_status,
        new_doc_name,
        new_doc_dept,
        new_doc_spec,
        new_doc_room,
        new_doc_fee,
        new_doc_exp,
        new_doc_msg,
        vault_key_dd,
        vault_val_input,
        vault_msg,
        tt_doc_dd,
        tt_shift_in,
        tt_msg,
        bot_plat_radio,
        bot_plat_in,
        bot_chat_in,
        bot_ticket_in,
        bot_msg,
        rec_qr_txt,
        rec_qr_img,
        rec_qr_out,
        files_msg,
        file_preview_code,
        backup_status_md,
        audit_search_in,
        audit_note_in,
    ]
    extra_clear_values = [
        "Receptionist Control Desk active — Pure-CSV Engine ready.",
        "all",
        "ALL",
        "ALL",
        "",
        "COMPLETED",
        "",
        "",
        "",
        "",
        "",
        "",
        [],
        "",
        "",
        "",
        "dep_gen",
        "General Medicine",
        "Room 109",
        500.0,
        5,
        "",
        "hf_token",
        "",
        "",
        None,
        "",
        "",
        "all",
        "whatsapp",
        "",
        "",
        "",
        "",
        None,
        "",
        "",
        "",
        "",
        "",
        "",
    ]

    return {
        "root": root,
        "hydrate": _hydrate_receptionist,
        "hydration_outputs": hydration_outputs,
        "clear_hydration_values": clear_hydration_values,
        "extra_clear_outputs": extra_clear_outputs,
        "extra_clear_values": extra_clear_values,
        "named_components": {"rdb_df": rdb_df, "vault_df": vault_df},
    }
