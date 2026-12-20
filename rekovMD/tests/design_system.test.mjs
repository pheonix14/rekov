import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FORBIDDEN_PATTERNS = [
  /Orbitron/i,
  /#007aff/i,
  /#ffd60a/i,
  /#22C55E/i,
  /RITMO/i,
  /feTurbulence/i,
  /boxShadow:\s*['"`]0\s+0\s+\d+px/i,
  /box-shadow:\s*0\s+0\s+\d+px/i,
  /from\s+['"]next\//,
  /from\s+['"]@\/components\/common\/MediVERSENav['"]/,
  /from\s+['"]@\/services\/staffAuth['"]/,
];

function collectFiles(relDir, exts) {
  const dir = path.join(ROOT, relDir);
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(path.join(relDir, entry.name), exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

test('rekovMD web shell defines MediVERSE / XTREME tokens and Space Grotesk + Bebas Neue fonts with reduced motion', () => {
  const htmlPath = path.join(ROOT, 'web', 'index.html');
  const tokensPath = path.join(ROOT, 'web', 'styles', 'tokens.css');
  const appCssPath = path.join(ROOT, 'web', 'styles', 'app.css');
  const loginPath = path.join(ROOT, 'web', 'components', 'LoginView.tsx');
  const shellPath = path.join(ROOT, 'web', 'components', 'AppShell.tsx');

  for (const p of [htmlPath, tokensPath, appCssPath, loginPath, shellPath]) {
    assert.equal(fs.existsSync(p), true, `Missing required file: ${path.relative(ROOT, p)}`);
  }

  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.match(html, /Bebas\+Neue/, 'index.html must load Bebas Neue display font');
  assert.match(html, /Space\+Grotesk/, 'index.html must load Space Grotesk font');
  assert.match(html, /rekovMD/, 'index.html must brand as rekovMD');

  const tokens = fs.readFileSync(tokensPath, 'utf8');
  for (const hex of ['#000000', '#D91636', '#FFFFFF', '#4ADE80']) {
    assert.equal(tokens.includes(hex), true, `tokens.css missing required MediVERSE/XTREME token hex ${hex}`);
  }
  assert.equal(tokens.includes('#22C55E'), false, 'tokens.css must not use legacy bright #22C55E');

  const appCss = fs.readFileSync(appCssPath, 'utf8');
  assert.match(appCss, /prefers-reduced-motion:\s*reduce/, 'app.css must disable transitions for reduced motion');
  assert.match(appCss, /@keyframes\s+rmdPanelEnter/, 'app.css must define hardware-accelerated rmdPanelEnter keyframe');
  assert.match(appCss, /@keyframes\s+rmdCopilotPop/, 'app.css must define rmdCopilotPop keyframe for Ask Assistant popup');
  assert.match(appCss, /@keyframes\s+rmdSpin/, 'app.css must define rmdSpin circular spinner keyframe');
  assert.match(appCss, /@keyframes\s+rmdSweep/, 'app.css must define rmdSweep progress sweep keyframe');
  assert.match(appCss, /@keyframes\s+rmdShimmer/, 'app.css must define rmdShimmer skeleton loading keyframe');
  assert.match(appCss, /@keyframes\s+rmdPulseDot/, 'app.css must define rmdPulseDot status pulse keyframe');
  assert.match(appCss, /\.rmd-spinner\b/, 'app.css must define global .rmd-spinner loading circle');
  assert.match(appCss, /\.rmd-statusbar\b/, 'app.css must style persistent database status bar');
  assert.match(appCss, /\.rmd-cmdk-dialog\b/, 'app.css must style Ctrl+K command palette');
  assert.match(appCss, /\.rmd-bento-grid\b/, 'app.css must define Bento dashboard grid styles');
  assert.match(appCss, /\.rmd-topbar\s*\{[^}]*min-height:\s*var\(--md-topbar-height\)/, 'app.css .rmd-topbar must use min-height so wrapping never overflows');
  assert.match(appCss, /@media\s*\(max-width:\s*767px\)[\s\S]*\.rmd-topbar\s*\{[^}]*flex-direction:\s*column/, 'app.css mobile media query must stack .rmd-topbar cleanly');

  const shellSrc = fs.readFileSync(shellPath, 'utf8');
  assert.match(shellSrc, /rmd-statusbar/, 'AppShell must render persistent bottom database telemetry statusbar');
  assert.match(shellSrc, /Ctrl\+K|⌘K|onOpenCmdPalette/, 'AppShell must expose Command Palette trigger');
  assert.match(shellSrc, /Collapse sidebar|Expand sidebar/, 'AppShell must support collapsible sidebar toggle');
  assert.match(shellSrc, /EngineStatusCard|Pure-CSV Engine|rmd-sidebar-promo/, 'AppShell must include bottom sidebar status card');

  const spinnerPath = path.join(ROOT, 'web', 'components', 'Spinner.tsx');
  const bentoPath = path.join(ROOT, 'web', 'components', 'BentoWidgets.tsx');
  assert.equal(fs.existsSync(spinnerPath), true, 'Missing shared Spinner.tsx loading circle component');
  assert.equal(fs.existsSync(bentoPath), true, 'Missing shared BentoWidgets.tsx cloned dashboard charts component');

  const loginSrc = fs.readFileSync(loginPath, 'utf8');
  assert.match(loginSrc, /rekovd/, 'LoginView must provide rekovd tester quick fill');
  assert.match(loginSrc, /rekovm/, 'LoginView must provide rekovm tester quick fill');
});

test('rekovMD web, doctor, and receptionist sources contain zero forbidden patterns or hardcoded vault secrets', () => {
  const files = [
    ...collectFiles('web', ['.ts', '.tsx', '.css', '.html']),
    ...collectFiles('doctor', ['.ts', '.tsx']),
    ...collectFiles('receptionist', ['.ts', '.tsx']),
  ];
  assert.ok(files.length >= 22, `Expected >= 22 files across web/doctor/receptionist, got ${files.length}`);
  const violations = [];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.test(content)) {
        violations.push(`${path.relative(ROOT, file)} matched ${pat}`);
      }
    }
  }
  assert.deepEqual(violations, []);

  const doctorView = fs.readFileSync(path.join(ROOT, 'doctor', 'DoctorDeskView.tsx'), 'utf8');
  assert.match(doctorView, /AppShell/, 'DoctorDeskView must use AppShell M3 Navigation Rail');
  assert.match(doctorView, /DOCTOR ABSENT/, 'DoctorDeskView must render explicit DOCTOR ABSENT state');

  const starMenu = fs.readFileSync(path.join(ROOT, 'doctor', 'DoctorStarMenu.tsx'), 'utf8');
  assert.equal(starMenu.includes("'/history'"), false, 'DoctorStarMenu must drop /history link');
  assert.equal(doctorView.includes("'/history'"), false, 'DoctorDeskView must drop /history link');

  const recView = fs.readFileSync(path.join(ROOT, 'receptionist', 'ReceptionistDeskView.tsx'), 'utf8');
  assert.match(recView, /AppShell/, 'ReceptionistDeskView must use AppShell M3 Navigation Rail');
  assert.match(recView, /fetchRmdStaffDirectory/, 'ReceptionistDeskView must load read-only /auth/rmd-staff accounts');
  assert.match(recView, /Autosave/i, 'ReceptionistDeskView must retain Autosave toggle');
  assert.equal(/\btopPills\s*=/.test(recView), false, 'ReceptionistDeskView must not duplicate rail tabs in topPills');
  assert.equal(/\btopPills\s*=/.test(doctorView), false, 'DoctorDeskView must not duplicate rail tabs in topPills');
  assert.equal(recView.includes("'botchats'"), false, 'ReceptionistDeskView must replace botchats with records (All Records)');
  for (const tabId of ['queue', 'records', 'rdb', 'apikeys', 'schedule', 'departments', 'backup', 'history', 'home']) {
    assert.match(recView, new RegExp(`id:\\s*'${tabId}'`), `ReceptionistDeskView missing rail section ${tabId}`);
  }
  assert.match(recView, /label:\s*'All Records'/, 'ReceptionistDeskView must label records rail item All Records');
  assert.match(recView, /data-testid="receptionist-home-empty"/, 'ReceptionistDeskView Home view must render empty workspace');

  const keysPanel = fs.readFileSync(path.join(ROOT, 'receptionist', 'CloudApiKeysPanel.tsx'), 'utf8');
  for (const deadLiteral of ['b8bd874248', 'wasender_api_key_backup', 'DEFAULT_VAULT_PLACEHOLDERS', 'cloud_key', 'gemini_api_key']) {
    assert.equal(keysPanel.includes(deadLiteral), false, `CloudApiKeysPanel must not contain ${deadLiteral}`);
  }

  const allRecordsPanel = fs.readFileSync(path.join(ROOT, 'receptionist', 'BotRegistrationsPanel.tsx'), 'utf8');
  assert.match(allRecordsPanel, /All Records/, 'BotRegistrationsPanel must be titled All Records');
  assert.match(allRecordsPanel, /updateChannelRecord/, 'All Records panel must allow editing name and details');
  for (const ch of ['whatsapp', 'telegram', 'kiosk', 'phone']) {
    assert.match(allRecordsPanel, new RegExp(`'${ch}'`), `All Records panel missing channel filter ${ch}`);
  }

  const auditPanel = fs.readFileSync(path.join(ROOT, 'receptionist', 'ReceptionistHistoryAudit.tsx'), 'utf8');
  assert.match(auditPanel, /LOCKED\s*·\s*READ-ONLY/, 'ReceptionistHistoryAudit must remain strictly locked read-only');
  assert.equal(/handleDraftChange|commitPatientSave/.test(auditPanel), false, 'ReceptionistHistoryAudit must not allow inline record editing');

  const calPanel = fs.readFileSync(path.join(ROOT, 'receptionist', 'TimetableCalendarPanel.tsx'), 'utf8');
  assert.match(calPanel, /calendar-bottom-controls/, 'TimetableCalendarPanel must place Month/Week/Day & arrows in bottom footer');
  assert.equal(/Fee:|formatPrice\(row\.doctor/.test(calPanel), false, 'TimetableCalendarPanel must not display consultation fees');

  const deptPanel = fs.readFileSync(path.join(ROOT, 'receptionist', 'DeptStaffTabsPanel.tsx'), 'utf8');
  assert.match(deptPanel, /dept-staff-tabs-panel/, 'DeptStaffTabsPanel must render departments as interactive tabs instead of a list');
  assert.match(deptPanel, /rmd-pill-tab/, 'DeptStaffTabsPanel must use rounded capsule tab pills');

  const fluidDir = path.join(ROOT, 'fluidai');
  const fluidFiles = collectFiles('fluidai', ['.ts', '.tsx']);
  assert.ok(fluidFiles.length >= 7, `Expected >= 7 files in dedicated fluidai/ folder, got ${fluidFiles.length}`);
  const fluidViolations = [];
  for (const file of fluidFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.test(content)) {
        fluidViolations.push(`${path.relative(ROOT, file)} matched ${pat}`);
      }
    }
  }
  assert.deepEqual(fluidViolations, [], 'fluidai/ components must satisfy MediVERSE/XTREME tokens');

  const askAgentPopup = fs.readFileSync(path.join(fluidDir, 'AskAgentPopup.tsx'), 'utf8');
  assert.match(askAgentPopup, /Ask Agent/, 'AskAgentPopup must use Ask Agent title');
  assert.match(askAgentPopup, /HexConeExpand/, 'AskAgentPopup must render expanding hexagonal cones animation');
  assert.match(askAgentPopup, /fluid-history-btn/, 'AskAgentPopup must include real-time History button');
  assert.match(askAgentPopup, /fluid-model-select-btn/, 'AskAgentPopup must include real-time Model Select button');
  assert.match(askAgentPopup, /Spinner/, 'AskAgentPopup must render circular Spinner while thinking');

  const fluidBg = fs.readFileSync(path.join(fluidDir, 'FluidGraffitiBg.tsx'), 'utf8');
  assert.match(fluidBg, /panda-glow\.png/, 'FluidGraffitiBg must display centered glowing Panda backdrop');

  const fluidDock = fs.readFileSync(path.join(fluidDir, 'FluidAiDock.tsx'), 'utf8');
  assert.match(fluidDock, /fluid-home-hub-btn/, 'FluidAiDock must render bottom-right Graffiti Home launcher');
  assert.match(fluidDock, /fluid-three-dots-btn/, 'FluidAiDock must expose More Options / Folders');

  const folderMenu = fs.readFileSync(path.join(fluidDir, 'FolderManagersMenu.tsx'), 'utf8');
  assert.match(folderMenu, /File Manager/, 'FolderManagersMenu must include File Manager');
  assert.match(folderMenu, /QR Scanner/, 'FolderManagersMenu must include QR Scanner');

  const printBill = fs.readFileSync(path.join(fluidDir, 'PrintableFinalBill.tsx'), 'utf8');
  assert.match(printBill, /rmd-printable-final-bill/, 'PrintableFinalBill must define single-page print sheet container');

  const doctorChat = fs.readFileSync(path.join(ROOT, 'doctor', 'DoctorAiChatModal.tsx'), 'utf8');
  assert.match(doctorChat, /Ask Agent/, 'DoctorAiChatModal must be renamed to Ask Agent');
  assert.equal(doctorChat.includes('Clinical Copilot'), false, 'DoctorAiChatModal must replace Clinical Copilot label with Ask Agent');
  assert.equal(doctorChat.includes("justifyContent: 'flex-end'"), false, 'DoctorAiChatModal must open as a centered popup modal');
  assert.match(doctorChat, /rmd-copilot-popup/, 'DoctorAiChatModal must use rmd-copilot-popup spring animation');
  assert.match(doctorChat, /Spinner/, 'DoctorAiChatModal must display circular loading Spinner');

  assert.equal(doctorView.includes('Clinical Copilot'), false, 'DoctorDeskView must replace Clinical Copilot with Ask Agent');
  assert.match(doctorView, /Ask Agent/, 'DoctorDeskView must label the assistant control Ask Agent');
  assert.match(doctorView, /Bento|Dashboard/i, 'DoctorDeskView must include cloned Bento dashboard widgets');
  assert.match(recView, /Ask Agent/, 'ReceptionistDeskView must label the assistant control Ask Agent');
  assert.match(recView, /Bento|Dashboard/i, 'ReceptionistDeskView must include cloned Bento dashboard widgets');
});
