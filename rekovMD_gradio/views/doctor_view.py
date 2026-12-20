"""Doctor Consultation Desk UI builder for rekovMD Gradio."""

from __future__ import annotations

from typing import Any, Dict

import gradio as gr
import pandas as pd

from .. import services


def build_doctor_desk_ui(session_state: gr.State) -> Dict[str, Any]:
    """Construct Doctor Desk Gradio components and wire role-verified clinical handlers."""
    with gr.Column(visible=False, elem_id="rmd-doctor-view") as root:
        topbar_html = gr.HTML()
        status_banner = gr.Markdown("Doctor marked **PRESENT** — consultation controls unlocked.")

        with gr.Row():
            doc_switcher = gr.Dropdown(
                label="Signed-In Doctor Profile",
                choices=services.list_doctor_choices(),
                value="doc_5",
                interactive=False,
                scale=3,
            )
            show_all_cb = gr.Checkbox(label="All Patients (Hospital)", value=False, scale=1)
            presence_btn = gr.Button("Toggle PRESENT / ABSENT", variant="secondary", scale=1)
            refresh_btn = gr.Button("Refresh & Sync", variant="primary", scale=1)

        with gr.Tabs():
            with gr.Tab("Dashboard & Queue"):
                bento_html = gr.HTML()
                with gr.Row():
                    with gr.Column(scale=2):
                        with gr.Row():
                            call_next_btn = gr.Button("Call Next Patient", variant="primary")
                            start_consult_btn = gr.Button("Start Consult (P)")
                            complete_btn = gr.Button("Complete Visit")
                            skip_btn = gr.Button("Mark Absent (A)")
                            requeue_btn = gr.Button("Requeue Waiting")
                        queue_df = gr.Dataframe(
                            label="Clinical Queue",
                            interactive=False,
                            show_search="filter",
                            wrap=True,
                        )
                    with gr.Column(scale=1):
                        selected_ticket_id = gr.Dropdown(label="Inspected Patient Ticket", choices=[], value=None)
                        dossier_md = gr.Markdown("### Select a patient ticket")

            with gr.Tab("QR Receipt Scanner & Upgrade"):
                with gr.Row():
                    with gr.Column(scale=1):
                        qr_image = gr.Image(
                            label="Scan Receipt QR (Webcam / Upload / Clipboard)",
                            sources=["upload", "webcam", "clipboard"],
                            type="pil",
                        )
                        qr_text = gr.Textbox(
                            label="Or Paste Receipt QR URL / Token Number",
                            placeholder="GEN-101 or http://.../receipt?ticket=...",
                        )
                        qr_verify_btn = gr.Button("Verify Patient Receipt QR", variant="primary")
                        qr_result_md = gr.Markdown("Scan or enter a receipt QR to load consultation details.")
                    with gr.Column(scale=1):
                        up_ticket_id = gr.Textbox(label="Verified Ticket ID", placeholder="Ticket ID")
                        up_diag = gr.Textbox(label="Diagnosis", lines=2, placeholder="Primary clinical diagnosis...")
                        up_rx = gr.Textbox(label="Prescription (Rx)", lines=3, placeholder="Medication dosage and duration...")
                        up_notes = gr.Textbox(label="Doctor Advice / Notes", lines=2, placeholder="Follow-up notes...")
                        with gr.Row():
                            up_base_fee = gr.Number(label="Base Fee (INR)", value=0.0)
                            up_mark_status = gr.Dropdown(
                                label="Post-Upgrade Status",
                                choices=["IN_CONSULTATION", "COMPLETED"],
                                value="IN_CONSULTATION",
                            )
                        up_extras = gr.Textbox(
                            label="Extra Tests / Charges (one `Label: Amount` per line)",
                            lines=2,
                            placeholder="CBC Panel: 250\nECG: 300",
                        )
                        upgrade_save_btn = gr.Button("Generate Upgraded Receipt PDF", variant="primary")
                        upgrade_status_md = gr.Markdown()

            with gr.Tab("Ask Assistant"):
                doc_chat_backend = gr.Markdown("Backend: `assistant:ready`")
                doc_chatbot = gr.Chatbot(label="Ask Assistant (Clinical Dossier + Queue AI)", height=390, buttons=["copy"])
                with gr.Row():
                    doc_chat_input = gr.Textbox(
                        label="Ask Clinical Assistant",
                        placeholder="Ask about vitals, labs, medications, queue priority...",
                        scale=4,
                    )
                    doc_chat_send_btn = gr.Button("Ask", variant="primary", scale=1)
                with gr.Row():
                    doc_chat_brief_btn = gr.Button("Brief Current Patient")
                    doc_prompt_labs_btn = gr.Button("Summarize Labs & Docs")
                    doc_prompt_queue_btn = gr.Button("Priority Queue Check")
                    doc_upload_type = gr.Dropdown(
                        label="Doc Type",
                        choices=["lab_report", "prescription", "imaging", "clinical_note"],
                        value="lab_report",
                        scale=1,
                    )
                    doc_upload_file = gr.File(label="Attach & Analyze Medical File", type="filepath", scale=2)

    active_doc_state = gr.State("doc_5")

    def _unauth_hydration(err_msg: str):
        vals = [gr.update()] * 21
        vals[3] = err_msg
        return tuple(vals)

    def _hydrate_doctor(
        doc_id: str,
        show_all: bool,
        explicit_ticket: str | None = None,
        session: Dict[str, Any] | None = None,
    ):
        if session is not None:
            ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
            if not ok:
                return _unauth_hydration(err)
        snap = services.get_doctor_workspace(doc_id, bool(show_all))
        is_present = bool(snap["is_present"])
        tid = explicit_ticket or (str(snap["active_ticket"].get("ticket_id")) if snap["active_ticket"] else None)
        chosen = next((t for t in snap["pool"] if str(t.get("ticket_id")) == tid), snap["active_ticket"])
        banner = (
            f"Doctor **{snap['doctor'].get('name', doc_id)}** is **PRESENT** — desk active."
            if is_present
            else "**[STATUS: DOCTOR ABSENT]** Consultation controls, QR Scanner, and Ask Assistant are locked. Toggle PRESENT to resume."
        )
        lock = gr.update(interactive=is_present)
        return (
            snap["doctor_id"],
            gr.update(choices=services.list_doctor_choices(), value=snap["doctor_id"]),
            snap["topbar_html"],
            banner,
            snap["bento_html"],
            snap["queue_df"],
            gr.update(choices=snap["ticket_choices"], value=tid),
            services.format_dossier_markdown(chosen),
            *([lock] * 13),
        )

    hydration_outputs = [
        active_doc_state,
        doc_switcher,
        topbar_html,
        status_banner,
        bento_html,
        queue_df,
        selected_ticket_id,
        dossier_md,
        call_next_btn,
        start_consult_btn,
        complete_btn,
        skip_btn,
        requeue_btn,
        qr_verify_btn,
        upgrade_save_btn,
        doc_chat_send_btn,
        doc_chat_brief_btn,
        doc_prompt_labs_btn,
        doc_prompt_queue_btn,
        doc_chat_input,
        doc_upload_file,
    ]

    def _on_toggle_all(doc_id: str, show_all: bool, session: Dict[str, Any] | None):
        return _hydrate_doctor(doc_id, show_all, session=session)

    show_all_cb.change(_on_toggle_all, inputs=[active_doc_state, show_all_cb, session_state], outputs=hydration_outputs)

    def _on_refresh(doc_id: str, show_all: bool, tid: str | None, session: Dict[str, Any] | None):
        ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
        if not ok:
            return _unauth_hydration(err)
        services.trigger_sync_and_backup()
        return _hydrate_doctor(doc_id, show_all, tid, session=session)

    refresh_btn.click(_on_refresh, inputs=[active_doc_state, show_all_cb, selected_ticket_id, session_state], outputs=hydration_outputs)

    def _on_toggle_presence(doc_id: str, show_all: bool, session: Dict[str, Any] | None):
        ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
        if not ok:
            return _unauth_hydration(err)
        snap = services.get_doctor_workspace(doc_id, bool(show_all))
        _, _, banner = services.toggle_doctor_presence_state(snap["doctor_id"], not snap["is_present"])
        out = list(_hydrate_doctor(snap["doctor_id"], show_all, session=session))
        out[3] = banner
        return tuple(out)

    presence_btn.click(_on_toggle_presence, inputs=[active_doc_state, show_all_cb, session_state], outputs=hydration_outputs)

    def _on_select_ticket(doc_id: str, show_all: bool, tid: str | None, session: Dict[str, Any] | None):
        return _hydrate_doctor(doc_id, show_all, tid, session=session)

    selected_ticket_id.change(_on_select_ticket, inputs=[active_doc_state, show_all_cb, selected_ticket_id, session_state], outputs=hydration_outputs)

    def _on_row_select(df: pd.DataFrame, doc_id: str, show_all: bool, session: Dict[str, Any] | None, evt: gr.SelectData):
        ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
        if not ok:
            return _unauth_hydration(err)
        tid = None
        if isinstance(df, pd.DataFrame) and evt is not None:
            row_idx = evt.index[0] if isinstance(evt.index, (list, tuple)) else int(evt.index)
            if 0 <= row_idx < len(df) and "Ticket ID" in df.columns:
                tid = str(df.iloc[row_idx]["Ticket ID"])
        return _hydrate_doctor(doc_id, show_all, tid, session=session)

    queue_df.select(_on_row_select, inputs=[queue_df, active_doc_state, show_all_cb, session_state], outputs=hydration_outputs)

    def _on_call_next(doc_id: str, show_all: bool, session: Dict[str, Any] | None):
        ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
        if not ok:
            return _unauth_hydration(err)
        called_tid, msg = services.doctor_call_next(doc_id, show_all)
        out = list(_hydrate_doctor(doc_id, show_all, called_tid, session=session))
        out[3] = msg
        return tuple(out)

    call_next_btn.click(_on_call_next, inputs=[active_doc_state, show_all_cb, session_state], outputs=hydration_outputs)

    def _make_status_cb(target_status: str):
        def _cb(doc_id: str, show_all: bool, tid: str | None, session: Dict[str, Any] | None):
            ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
            if not ok:
                return _unauth_hydration(err)
            msg = services.doctor_set_ticket_status(doc_id, tid or "", target_status)
            out = list(_hydrate_doctor(doc_id, show_all, tid, session=session))
            out[3] = msg
            return tuple(out)
        return _cb

    start_consult_btn.click(_make_status_cb("IN_CONSULTATION"), inputs=[active_doc_state, show_all_cb, selected_ticket_id, session_state], outputs=hydration_outputs)
    complete_btn.click(_make_status_cb("COMPLETED"), inputs=[active_doc_state, show_all_cb, selected_ticket_id, session_state], outputs=hydration_outputs)
    skip_btn.click(_make_status_cb("SKIPPED"), inputs=[active_doc_state, show_all_cb, selected_ticket_id, session_state], outputs=hydration_outputs)
    requeue_btn.click(_make_status_cb("WAITING"), inputs=[active_doc_state, show_all_cb, selected_ticket_id, session_state], outputs=hydration_outputs)

    def _on_verify_qr(qr_raw: str, img_val: Any, doc_id: str, show_all: bool, session: Dict[str, Any] | None):
        ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
        if not ok:
            return "", err, 0.0, "", "", ""
        snap = services.get_doctor_workspace(doc_id, show_all)
        return services.doctor_scan_qr(qr_raw, img_val, snap["doctor_id"], str(snap["doctor"].get("name") or ""))

    qr_verify_btn.click(
        _on_verify_qr,
        inputs=[qr_text, qr_image, active_doc_state, show_all_cb, session_state],
        outputs=[up_ticket_id, qr_result_md, up_base_fee, up_diag, up_rx, up_notes],
    )

    def _on_upgrade_receipt(tid: str, doc_id: str, show_all: bool, diag: str, rx: str, notes: str, fee: float, extras: str, mstat: str, session: Dict[str, Any] | None):
        ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
        if not ok:
            return err
        snap = services.get_doctor_workspace(doc_id, show_all)
        return services.doctor_upgrade_receipt_action(tid, snap["doctor_id"], str(snap["doctor"].get("name") or ""), diag, rx, notes, fee, extras, mstat)

    upgrade_save_btn.click(
        _on_upgrade_receipt,
        inputs=[up_ticket_id, active_doc_state, show_all_cb, up_diag, up_rx, up_notes, up_base_fee, up_extras, up_mark_status, session_state],
        outputs=[upgrade_status_md],
    )

    def _run_doc_chat(doc_id: str, tid: str | None, msg: str, hist: list, mode: str, session: Dict[str, Any] | None):
        ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
        if not ok:
            return hist or [], f"assistant:unauthorized ({err})"
        snap = services.get_doctor_workspace(doc_id, False)
        return services.doctor_ask_assistant_chat(
            snap["doctor_id"],
            str(snap["doctor"].get("name") or ""),
            tid or "",
            msg,
            hist,
            mode=mode,
        )

    def _on_chat(doc_id: str, tid: str | None, msg: str, hist: list, session: Dict[str, Any] | None):
        new_hist, backend = _run_doc_chat(doc_id, tid, msg, hist, "chat", session)
        return new_hist, backend, ""

    doc_chat_send_btn.click(_on_chat, inputs=[active_doc_state, selected_ticket_id, doc_chat_input, doc_chatbot, session_state], outputs=[doc_chatbot, doc_chat_backend, doc_chat_input])
    doc_chat_input.submit(_on_chat, inputs=[active_doc_state, selected_ticket_id, doc_chat_input, doc_chatbot, session_state], outputs=[doc_chatbot, doc_chat_backend, doc_chat_input])
    doc_chat_brief_btn.click(
        lambda d, t, h, s: _run_doc_chat(d, t, "", h, "brief", s),
        inputs=[active_doc_state, selected_ticket_id, doc_chatbot, session_state],
        outputs=[doc_chatbot, doc_chat_backend],
    )
    doc_prompt_labs_btn.click(
        lambda d, t, h, s: _run_doc_chat(d, t, "Summarize uploaded labs and attached clinical notes for this patient.", h, "chat", s),
        inputs=[active_doc_state, selected_ticket_id, doc_chatbot, session_state],
        outputs=[doc_chatbot, doc_chat_backend],
    )
    doc_prompt_queue_btn.click(
        lambda d, t, h, s: _run_doc_chat(d, t, "Review current waiting queue priority and who needs urgent attention.", h, "chat", s),
        inputs=[active_doc_state, selected_ticket_id, doc_chatbot, session_state],
        outputs=[doc_chatbot, doc_chat_backend],
    )

    def _on_upload_file(doc_id: str, tid: str | None, fpath: str | None, dtype: str, hist: list, session: Dict[str, Any] | None):
        ok, err = services.require_doctor_session(session, target_doctor_id=doc_id)
        if not ok:
            return hist or [], f"assistant:unauthorized ({err})"
        return services.doctor_upload_and_analyze_action(doc_id, tid or "", fpath, dtype, hist)

    doc_upload_file.change(
        _on_upload_file,
        inputs=[active_doc_state, selected_ticket_id, doc_upload_file, doc_upload_type, doc_chatbot, session_state],
        outputs=[doc_chatbot, doc_chat_backend],
    )

    clear_hydration_values = [
        "doc_5",
        gr.update(value=None),
        "",
        "Signed out.",
        "",
        pd.DataFrame(columns=["Ticket ID", "Token", "Patient", "Status", "Priority", "Doctor", "Room", "Fee", "Est. Call"]),
        gr.update(choices=[], value=None),
        "### Sign in to view patient dossier.",
        *([gr.update(interactive=False)] * 11),
        gr.update(value="", interactive=False),
        gr.update(value=None, interactive=False),
    ]

    extra_clear_outputs = [
        show_all_cb,
        doc_chatbot,
        doc_chat_backend,
        qr_text,
        qr_image,
        qr_result_md,
        up_ticket_id,
        up_diag,
        up_rx,
        up_notes,
        up_base_fee,
        up_extras,
        up_mark_status,
        upgrade_status_md,
    ]
    extra_clear_values = [
        False,
        [],
        "Backend: `assistant:ready`",
        "",
        None,
        "Scan or enter a receipt QR to load consultation details.",
        "",
        "",
        "",
        "",
        0.0,
        "",
        "IN_CONSULTATION",
        "",
    ]

    return {
        "root": root,
        "active_doc_state": active_doc_state,
        "doc_switcher": doc_switcher,
        "hydrate": _hydrate_doctor,
        "hydration_outputs": hydration_outputs,
        "clear_hydration_values": clear_hydration_values,
        "extra_clear_outputs": extra_clear_outputs,
        "extra_clear_values": extra_clear_values,
    }
