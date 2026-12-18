"""Dark Forest Green & Obsidian Black theme tokens, fonts, and CSS for rekovMD Gradio UI."""

from __future__ import annotations

import gradio as gr

GRADIO_HEAD = """
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Roboto+Mono:wght@400;500;600&family=Roboto:wght@400;500;700&display=swap" rel="stylesheet" />
<script>
  (function () {
    const enforceDark = () => {
      document.documentElement.classList.add('dark');
      if (document.body) document.body.classList.add('dark');
    };
    const collapseSidebarOnMobile = (attempts = 0) => {
      if (window.innerWidth > 860) return;
      const openSidebar = document.querySelector('.sidebar.open');
      const toggle = document.querySelector('button[aria-label="Toggle Sidebar"]');
      if (openSidebar && toggle) {
        toggle.click();
      } else if (attempts < 8) {
        setTimeout(() => collapseSidebarOnMobile(attempts + 1), 250);
      }
    };
    enforceDark();
    document.addEventListener('DOMContentLoaded', () => {
      enforceDark();
      setTimeout(() => collapseSidebarOnMobile(0), 250);
    });
  })();
</script>
""".strip()


GRADIO_CSS = """
:root,
body,
.gradio-container {
  --rmd-bg: #000000;
  --rmd-panel: #050806;
  --rmd-card: #090F0B;
  --rmd-elevated: #0E1712;
  --rmd-hover: #132018;
  --rmd-border: #1B2D22;
  --rmd-border-strong: #264231;
  --rmd-green: #146C38;
  --rmd-green-hover: #198043;
  --rmd-green-deep: #0B2617;
  --rmd-green-mint: #6EE7B7;
  --rmd-text: #EDF4EF;
  --rmd-muted: #879D8F;
  background-color: #000000 !important;
  color: #EDF4EF !important;
  font-family: 'Roboto', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif !important;
}

.gradio-container {
  max-width: 100% !important;
  min-height: 100vh !important;
  padding: 14px 18px !important;
  background: #000000 !important;
}

/* Sidebar styling */
aside.sidebar,
.gradio-container .sidebar {
  background: #050806 !important;
  border-right: 1px solid #18281E !important;
}

/* Tab pills matching Overview reference */
.tab-nav,
div[role="tablist"] {
  border-bottom: 1px solid #18281E !important;
  gap: 6px !important;
  padding-bottom: 8px !important;
}

button[role="tab"] {
  border-radius: 999px !important;
  border: 1px solid #1B2D22 !important;
  background: #060B08 !important;
  color: #879D8F !important;
  font-weight: 500 !important;
  font-size: 13px !important;
  padding: 6px 14px !important;
  transition: background 150ms ease, color 150ms ease, border-color 150ms ease !important;
}

button[role="tab"][aria-selected="true"],
button[role="tab"].selected {
  background: #146C38 !important;
  border-color: #198043 !important;
  color: #ECFDF5 !important;
}

/* Crisp dark inputs & buttons */
.gr-box,
.gr-panel,
.block {
  background: #090F0B !important;
  border-color: #1B2D22 !important;
  border-radius: 12px !important;
}

button.primary {
  background: #146C38 !important;
  border-color: #198043 !important;
  color: #ECFDF5 !important;
}

button.primary:hover {
  background: #198043 !important;
}

#rmd-login-header {
  width: 100% !important;
  max-width: 520px !important;
  margin: 18px auto 8px auto !important;
  background: transparent !important;
  border: none !important;
  padding: 0 !important;
  box-shadow: none !important;
}

#rmd-login-header > * {
  width: 100% !important;
}

#rmd-login-card {
  max-width: 520px !important;
  margin: 0 auto !important;
}

input,
textarea,
select {
  color: #EDF4EF !important;
}

input::placeholder,
textarea::placeholder {
  color: #7C9687 !important;
  opacity: 1 !important;
}

/* Bento HTML cards & micro-animations */
@keyframes rmdGrSpin {
  to { transform: rotate(360deg); }
}

@keyframes rmdGrFade {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}

.rmd-gr-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 16px;
  border-radius: 14px;
  background: #050806;
  border: 1px solid #1B2D22;
  margin-bottom: 10px;
}

.rmd-gr-brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-weight: 700;
  font-size: 15px;
  color: #EDF4EF;
}

.rmd-gr-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  background: #0B2617;
  border: 1px solid #198043;
  color: #6EE7B7;
  font-size: 11.5px;
  font-weight: 500;
  font-family: 'Roboto Mono', monospace;
}

.rmd-gr-pill-muted {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  background: #0E1712;
  border: 1px solid #1B2D22;
  color: #879D8F;
  font-size: 11.5px;
  font-family: 'Roboto Mono', monospace;
}

.rmd-gr-bento {
  display: grid;
  grid-template-columns: minmax(0, 1.85fr) minmax(290px, 1fr);
  gap: 14px;
  animation: rmdGrFade 220ms ease-out;
}

.rmd-gr-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.rmd-gr-kpi-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.rmd-gr-kpi-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.rmd-gr-card {
  background: #090F0B;
  border: 1px solid #1B2D22;
  border-radius: 14px;
  padding: 14px 16px;
  box-shadow: inset 0 1px 0 rgba(110, 231, 183, 0.06);
}

.rmd-gr-hero-card {
  background: linear-gradient(135deg, #07190F 0%, #0E3A21 55%, #146C38 100%);
  border: 1px solid #198043;
  border-radius: 14px;
  padding: 16px 18px;
  color: #ECFDF5;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
}

.rmd-gr-flow-split {
  display: grid;
  grid-template-columns: minmax(0, 1.85fr) minmax(160px, 1fr);
  gap: 14px;
}

.rmd-gr-bars {
  display: grid;
  gap: 8px;
  align-items: end;
  height: 142px;
  padding-top: 18px;
}

.rmd-gr-bar-col {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  height: 100%;
  cursor: pointer;
}

.rmd-gr-track {
  width: 20px;
  height: 108px;
  border-radius: 999px;
  background: #0E1712;
  border: 1px solid #18281E;
  display: flex;
  align-items: flex-end;
  overflow: hidden;
}

.rmd-gr-fill {
  width: 100%;
  border-radius: 999px;
  background: linear-gradient(180deg, #198043 0%, #146C38 100%);
  transition: height 220ms ease-out;
}

.rmd-gr-tooltip {
  position: absolute;
  bottom: calc(100% + 4px);
  left: 50%;
  transform: translateX(-50%);
  background: #050806;
  border: 1px solid #264231;
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 11px;
  white-space: nowrap;
  z-index: 20;
  opacity: 0;
  pointer-events: none;
  box-shadow: 0 10px 22px rgba(0, 0, 0, 0.8);
  transition: opacity 120ms ease;
}

.rmd-gr-bar-col:hover .rmd-gr-tooltip {
  opacity: 1;
}

.rmd-gr-spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid #1B2D22;
  border-top-color: #6EE7B7;
  animation: rmdGrSpin 0.75s linear infinite;
}

/* Circular loading indicator on Gradio pending wraps */
.wrap .eta-bar,
.progress-text {
  color: #6EE7B7 !important;
  font-family: 'Roboto Mono', monospace !important;
}

@media (max-width: 1040px) {
  .rmd-gr-bento {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 720px) {
  .rmd-gr-kpi-3,
  .rmd-gr-kpi-2,
  .rmd-gr-flow-split {
    grid-template-columns: 1fr;
  }
}
""".strip()


def build_rekovmd_theme() -> gr.themes.Base:
    """Create strict Black & Dark Forest Green Gradio Base theme."""
    rmd_green = gr.themes.Color(
        c50="#ECFDF5",
        c100="#D1FAE5",
        c200="#A7F3D0",
        c300="#6EE7B7",
        c400="#34D399",
        c500="#198043",
        c600="#146C38",
        c700="#0E4F29",
        c800="#0B2617",
        c900="#090F0B",
        c950="#050806",
        name="rmd_green",
    )
    rmd_obsidian = gr.themes.Color(
        c50="#EDF4EF",
        c100="#C6D6CC",
        c200="#879D8F",
        c300="#53695C",
        c400="#2D3E33",
        c500="#1C2B21",
        c600="#132018",
        c700="#0E1712",
        c800="#090F0B",
        c900="#050806",
        c950="#000000",
        name="rmd_obsidian",
    )
    theme = gr.themes.Base(
        primary_hue=rmd_green,
        secondary_hue=rmd_green,
        neutral_hue=rmd_obsidian,
        font=(gr.themes.GoogleFont("Roboto"), "sans-serif"),
        font_mono=(gr.themes.GoogleFont("Roboto Mono"), "monospace"),
    )
    return theme.set(
        body_background_fill="#000000",
        body_background_fill_dark="#000000",
        body_text_color="#EDF4EF",
        body_text_color_dark="#EDF4EF",
        body_text_color_subdued="#879D8F",
        body_text_color_subdued_dark="#879D8F",
        background_fill_primary="#090F0B",
        background_fill_primary_dark="#090F0B",
        background_fill_secondary="#0E1712",
        background_fill_secondary_dark="#0E1712",
        block_background_fill="#090F0B",
        block_background_fill_dark="#090F0B",
        block_border_color="#1B2D22",
        block_border_color_dark="#1B2D22",
        block_label_text_color="#879D8F",
        block_label_text_color_dark="#879D8F",
        panel_background_fill="#050806",
        panel_background_fill_dark="#050806",
        panel_border_color="#18281E",
        panel_border_color_dark="#18281E",
        border_color_primary="#1E3426",
        border_color_primary_dark="#1E3426",
        border_color_accent="#198043",
        border_color_accent_dark="#198043",
        button_primary_background_fill="#146C38",
        button_primary_background_fill_dark="#146C38",
        button_primary_background_fill_hover="#198043",
        button_primary_background_fill_hover_dark="#198043",
        button_primary_text_color="#ECFDF5",
        button_primary_text_color_dark="#ECFDF5",
        button_secondary_background_fill="#0E1712",
        button_secondary_background_fill_dark="#0E1712",
        button_secondary_background_fill_hover="#132018",
        button_secondary_background_fill_hover_dark="#132018",
        button_secondary_text_color="#EDF4EF",
        button_secondary_text_color_dark="#EDF4EF",
        input_background_fill="#050806",
        input_background_fill_dark="#050806",
        input_border_color="#1B2D22",
        input_border_color_dark="#1B2D22",
        table_text_color="#EDF4EF",
        table_text_color_dark="#EDF4EF",
    )
