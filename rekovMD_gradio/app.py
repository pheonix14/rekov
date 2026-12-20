"""Main Gradio Blocks application & FastAPI mount helpers for rekovMD."""

from __future__ import annotations

from typing import Any, Dict, Tuple

import gradio as gr

from . import services
from .theme import GRADIO_CSS, GRADIO_HEAD, build_rekovmd_theme
from .views import build_doctor_desk_ui, build_receptionist_desk_ui


def get_gradio_mount_kwargs() -> Dict[str, Any]:
    """Return consistent theme, CSS, head, and chrome kwargs for Gradio 6 mount & launch."""
    return {
        "theme": build_rekovmd_theme(),
        "css": GRADIO_CSS,
        "head": GRADIO_HEAD,
        "footer_links": [],
    }


def _default_session() -> Dict[str, Any]:
    return {"authenticated": False, "role": "", "user_id": "", "user_name": "", "token": ""}


def build_rekovmd_gradio() -> gr.Blocks:
    """Build complete role-isolated rekovMD Clinical & Operations Gradio interface."""
    with gr.Blocks(title="rekovMD — Clinical & Operations") as demo:
        session_state = gr.State(_default_session())

        with gr.Sidebar(open=True, width=285):
            gr.Markdown(
                "## rekovMD\n"
                "**Clinical & Operations**\n\n"
                "`Pure-CSV Engine · Dark Forest Green`"
            )
            sidebar_status_md = gr.Markdown("Status: **Signed Out**\n\nSign in with `rekovd` or `rekovm`.")
            sidebar_sync_btn = gr.Button("Sync CSV Engine", variant="primary", visible=False)
            sidebar_signout_btn = gr.Button("Sign out", variant="secondary", visible=False)
            sidebar_sync_msg = gr.Markdown()

        # Login Screen
        with gr.Column(visible=True, elem_id="rmd-login-view") as login_group:
            gr.HTML(
                '<div class="rmd-gr-topbar" style="margin:0;">'
                '<div class="rmd-gr-brand">'
                '<span style="display:inline-flex;width:30px;height:30px;align-items:center;justify-content:center;'
                'border-radius:8px;background:#0B2617;border:1px solid #198043;color:#6EE7B7;">MD</span>'
                '<div><div>Sign in to rekovMD</div>'
                '<div style="font-size:12px;color:#879D8F;font-weight:400;">Doctor Consultation Desk &amp; Receptionist Operations (Gradio Edition)</div></div></div>'
                '<span class="rmd-gr-pill">Staff Portal</span>'
                '</div>',
                elem_id="rmd-login-header",
            )
            with gr.Column(elem_id="rmd-login-card", elem_classes=["rmd-gr-card"]):
                gr.Markdown("### Tester Quick Access")
                with gr.Row():
                    quick_rec_btn = gr.Button("Manager · rekovm", variant="secondary")
                    quick_doc_btn = gr.Button("Doctor · rekovd", variant="secondary")
                username_in = gr.Textbox(
                    label="Username",
                    placeholder="rekovd or rekovm",
                    elem_id="rmd-username",
                )
                password_in = gr.Textbox(
                    label="Password",
                    type="password",
                    placeholder="Enter staff password",
                    elem_id="rmd-password",
                )
                login_submit_btn = gr.Button("Continue →", variant="primary")
                login_msg_md = gr.Markdown()
                gr.Markdown("[Open Patient Kiosk (`/`)](/)")

        doctor_bundle = build_doctor_desk_ui(session_state)
        receptionist_bundle = build_receptionist_desk_ui(session_state)

        auth_outputs = [
            session_state,
            login_group,
            doctor_bundle["root"],
            receptionist_bundle["root"],
            login_msg_md,
            password_in,
            sidebar_status_md,
            sidebar_sync_btn,
            sidebar_signout_btn,
            sidebar_sync_msg,
            *doctor_bundle["hydration_outputs"],
            *doctor_bundle["extra_clear_outputs"],
            *receptionist_bundle["hydration_outputs"],
            *receptionist_bundle["extra_clear_outputs"],
        ]

        doc_out_len = len(doctor_bundle["hydration_outputs"])
        doc_extra_len = len(doctor_bundle["extra_clear_outputs"])
        rec_out_len = len(receptionist_bundle["hydration_outputs"])
        rec_extra_len = len(receptionist_bundle["extra_clear_outputs"])

        def _handle_login(username: str, password: str) -> Tuple[Any, ...]:
            ok, sess, msg = services.sign_in_staff(username, password)
            if not ok:
                return (
                    _default_session(),
                    gr.update(visible=True),
                    gr.update(visible=False),
                    gr.update(visible=False),
                    f"**[ERR]** {msg}",
                    gr.update(),
                    "Status: **Signed Out**",
                    gr.update(visible=False),
                    gr.update(visible=False),
                    "",
                    *([gr.update()] * (doc_out_len + doc_extra_len + rec_out_len + rec_extra_len)),
                )

            role = sess["role"]
            sb_status = f"Role: **{role}**\n\nUser: **{sess['user_name']}**\n\nID: `{sess['user_id']}`"
            if role == "DOCTOR":
                doc_vals = doctor_bundle["hydrate"](sess["user_id"], False, None, session=sess)
                return (
                    sess,
                    gr.update(visible=False),
                    gr.update(visible=True),
                    gr.update(visible=False),
                    "",
                    "",
                    sb_status,
                    gr.update(visible=True),
                    gr.update(visible=True),
                    "",
                    *doc_vals,
                    *doctor_bundle["extra_clear_values"],
                    *receptionist_bundle["clear_hydration_values"],
                    *receptionist_bundle["extra_clear_values"],
                )

            rec_vals = receptionist_bundle["hydrate"]("", "all", "ALL", "ALL", sess)
            return (
                sess,
                gr.update(visible=False),
                gr.update(visible=False),
                gr.update(visible=True),
                "",
                "",
                sb_status,
                gr.update(visible=True),
                gr.update(visible=True),
                "",
                *doctor_bundle["clear_hydration_values"],
                *doctor_bundle["extra_clear_values"],
                *rec_vals,
                *receptionist_bundle["extra_clear_values"],
            )

        login_submit_btn.click(_handle_login, inputs=[username_in, password_in], outputs=auth_outputs)
        password_in.submit(_handle_login, inputs=[username_in, password_in], outputs=auth_outputs)
        quick_doc_btn.click(lambda: _handle_login("rekovd", "rekovd"), outputs=auth_outputs)
        quick_rec_btn.click(lambda: _handle_login("rekovm", "rekovm"), outputs=auth_outputs)

        def _handle_signout(session: Dict[str, Any] | None) -> Tuple[Any, ...]:
            services.sign_out_staff(session)
            return (
                _default_session(),
                gr.update(visible=True),
                gr.update(visible=False),
                gr.update(visible=False),
                "Signed out cleanly.",
                "",
                "Status: **Signed Out**\n\nSign in with `rekovd` or `rekovm`.",
                gr.update(visible=False),
                gr.update(visible=False),
                "",
                *doctor_bundle["clear_hydration_values"],
                *doctor_bundle["extra_clear_values"],
                *receptionist_bundle["clear_hydration_values"],
                *receptionist_bundle["extra_clear_values"],
            )

        sidebar_signout_btn.click(_handle_signout, inputs=[session_state], outputs=auth_outputs)
        sidebar_sync_btn.click(services.trigger_sync_and_backup_for_session, inputs=[session_state], outputs=[sidebar_sync_msg])

        demo._rmd_login = _handle_login  # type: ignore[attr-defined]
        demo._rmd_signout = _handle_signout  # type: ignore[attr-defined]
        demo._rmd_auth_outputs = auth_outputs  # type: ignore[attr-defined]
        demo._rmd_rec_named = receptionist_bundle.get("named_components", {})  # type: ignore[attr-defined]

    return demo


if __name__ == "__main__":
    app_blocks = build_rekovmd_gradio()
    app_blocks.launch(server_name="0.0.0.0", server_port=7860, **get_gradio_mount_kwargs())
