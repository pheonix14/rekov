import os
import random
import sys
import time
import requests
from playwright.sync_api import sync_playwright

FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:3000").rstrip("/")
BACKEND_URL = os.getenv("BACKEND_URL", f"{FRONTEND_URL}/api/v1").rstrip("/")
CHECKED_DIR = os.path.expanduser(r"~\Desktop\checked")
RECEIPT_TEST_COUNT = max(1, int(os.getenv("RECEIPT_TEST_COUNT", "2")))
HEADLESS = os.getenv("PLAYWRIGHT_HEADLESS", "1") != "0"

os.makedirs(CHECKED_DIR, exist_ok=True)


def generate_random_patient():
    first_names = ["John", "Jane", "Alice", "Bob", "Charlie", "Diana", "Ethan", "Fiona", "George", "Hannah"]
    last_names = ["Smith", "Doe", "Johnson", "Brown", "Williams", "Jones", "Miller", "Davis", "Garcia", "Rodriguez"]
    name = f"{random.choice(first_names)} {random.choice(last_names)}"
    phone = f"9876{random.randint(100000, 999999)}"
    age = str(random.randint(20, 68))
    gender = random.choice(["Male", "Female"])
    return name, phone, age, gender


def resolve_receipt_url(raw_url: str) -> str:
    if raw_url.startswith(("http://", "https://")):
        return raw_url
    return f"{FRONTEND_URL}{'' if raw_url.startswith('/') else '/'}{raw_url}"


def run_test() -> int:
    print(f"Testing environment: {FRONTEND_URL} (count={RECEIPT_TEST_COUNT}, headless={HEADLESS})")
    passed = 0
    failures = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=HEADLESS)
        context = browser.new_context(viewport={"width": 1366, "height": 900})
        page = context.new_page()

        for i in range(1, RECEIPT_TEST_COUNT + 1):
            pdf_url = None
            ticket_id = None

            def handle_response(response):
                nonlocal pdf_url, ticket_id
                if "api/v1/kiosk/ticket" in response.url and response.status == 200:
                    try:
                        data = response.json()
                        ticket_id = data.get("ticket_id") or ticket_id
                        if data.get("receipt_pdf_url"):
                            pdf_url = data["receipt_pdf_url"]
                    except Exception as exc:
                        print(f"[DEBUG] Failed to parse create_ticket response: {exc}")

            page.on("response", handle_response)
            try:
                print(f"--- Generating Receipt {i}/{RECEIPT_TEST_COUNT} ---")
                name, phone, age, gender = generate_random_patient()

                # Start at Home -> Identity
                page.goto(f"{FRONTEND_URL}/home/", wait_until="domcontentloaded")
                page.wait_for_selector("button.btn-continue-slide", timeout=10000)
                page.click("button.btn-continue-slide")

                # Step 1: Patient Identity
                page.wait_for_url("**/kiosk/identity/**", timeout=10000)
                page.wait_for_selector("input[placeholder='e.g. Jane Doe']", timeout=8000)
                page.fill("input[placeholder='e.g. Jane Doe']", name)
                page.fill("input[placeholder='10-digit mobile number']", phone)
                page.click("button:has-text('CONTINUE ->')")

                # Step 2: Age, Gender (on top) & Bottom Attached Documents
                page.wait_for_url("**/kiosk/details/**", timeout=10000)
                page.wait_for_selector("#patient-age-input", timeout=8000)
                page.fill("#patient-age-input", age)
                page.click(f"button:has-text('{gender}')")
                page.click("button:has-text('CONTINUE ->')")

                # Step 3: Select Department
                page.wait_for_url("**/kiosk/service/**", timeout=10000)
                page.wait_for_selector("text=Cardiology", timeout=8000)
                page.click("text=Cardiology")
                page.click("button:has-text('CONTINUE ->')")

                # Step 4: Doctor Selection
                page.wait_for_url("**/kiosk/doctor/**", timeout=10000)
                page.wait_for_selector("text=SELECT A DOCTOR", timeout=8000)
                doc_btn = page.locator("text=Dr. Priya Patel").first
                if doc_btn.count() > 0:
                    doc_btn.click()
                page.click("button:has-text('CONTINUE ->')")

                # Step 5: Vitals -> Complete Check-In
                page.wait_for_url("**/kiosk/vitals/**", timeout=10000)
                page.wait_for_selector("button:has-text('COMPLETE CHECK-IN')", timeout=8000)
                page.click("button:has-text('COMPLETE CHECK-IN')")

                # Ticket confirmation modal
                page.wait_for_selector("text=CHECK-IN COMPLETE", timeout=25000)

                for _ in range(20):
                    if pdf_url or ticket_id:
                        break
                    page.wait_for_timeout(400)

                target_pdf = (
                    resolve_receipt_url(pdf_url)
                    if pdf_url
                    else (f"{BACKEND_URL}/doctors/receipt/{ticket_id}/pdf" if ticket_id else "")
                )
                if not target_pdf:
                    raise RuntimeError("Neither receipt_pdf_url nor ticket_id captured from create_ticket")

                # Wait briefly for PDF write/upload, falling back to backend receipt endpoint if remote URL is unavailable
                resp = None
                for _ in range(5):
                    try:
                        r = requests.get(target_pdf, timeout=8)
                        if r.status_code == 200 and r.content.startswith(b"%PDF"):
                            resp = r
                            break
                    except Exception:
                        pass
                    if ticket_id:
                        local_r = requests.get(f"{BACKEND_URL}/doctors/receipt/{ticket_id}/pdf", timeout=8)
                        if local_r.status_code == 200 and local_r.content.startswith(b"%PDF"):
                            resp = local_r
                            break
                    time.sleep(1)

                if not resp:
                    raise RuntimeError(f"Failed to download valid PDF from {target_pdf}")

                file_path = os.path.join(CHECKED_DIR, f"receipt_{i}.pdf")
                with open(file_path, "wb") as f:
                    f.write(resp.content)
                print(f"[OK] Receipt {i} saved ({len(resp.content)} bytes) -> {file_path}")
                passed += 1

                finish_btn = page.locator("button:has-text('NO, FINISH'), button:has-text('FINISH')").first
                if finish_btn.count() > 0:
                    finish_btn.click(force=True)
                    page.wait_for_timeout(500)
            except Exception as exc:
                print(f"[FAIL] Receipt {i}: {exc}")
                failures.append((i, str(exc)))
            finally:
                page.remove_listener("response", handle_response)

        browser.close()

    print(f"Summary: {passed}/{RECEIPT_TEST_COUNT} receipts verified.")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(run_test())
