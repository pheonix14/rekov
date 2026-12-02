import os
import requests
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from dotenv import load_dotenv
from app.core.database import SessionLocal, TicketModel
from app.core.config import settings

from pathlib import Path

load_dotenv()
_backend_env = Path(__file__).resolve().parents[3] / ".env"
_root_env = Path(__file__).resolve().parents[4] / ".env"
if _backend_env.exists():
    load_dotenv(_backend_env)
if _root_env.exists():
    load_dotenv(_root_env)

router = APIRouter(prefix="/ai", tags=["AI Summaries"])

class AISummaryResponse(BaseModel):
    summary: str

@router.get("/summary/{ticket_id}", response_model=AISummaryResponse)
def get_ai_summary(ticket_id: str):
    """Generate a medical summary using Hugging Face (Qwen model)."""
    resolved_id = ticket_id
    try:
        from DD.receipt_upgrade_service import parse_receipt_qr_payload
        from app.services.queue_service import queue_service
        parsed = parse_receipt_qr_payload(ticket_id)
        for cand in (parsed.get("candidates") or [ticket_id]):
            matched = queue_service.get_ticket(str(cand))
            if matched:
                resolved_id = matched.ticket_id
                break
    except Exception:
        pass

    db = SessionLocal()
    try:
        ticket = db.query(TicketModel).filter(TicketModel.ticket_id == resolved_id).first()
        if not ticket:
            ticket = db.query(TicketModel).filter(TicketModel.token_number == resolved_id).first()
        if not ticket:
            raise HTTPException(status_code=404, detail="Ticket not found")

        # Construct prompt
        prompt = (
            f"You are a medical assistant. Provide a very brief, professional 2-sentence summary "
            f"for a doctor regarding this patient:\\n"
            f"Patient Name: {ticket.patient_name}\\n"
            f"Triage Score: {ticket.triage_score}\\n"
            f"Combos Selected: {ticket.combos_selected}\\n"
            f"Priority: {ticket.priority_level}\\n"
            f"Summary:"
        )

        hf_api_token = (
            settings.CONFIG.get("hf_token")
            or settings.CONFIG.get("HF_TOKEN")
            or getattr(settings, "HF_TOKEN", "")
            or os.getenv("HF_API_TOKEN")
            or os.getenv("HUGGINGFACE_API_KEY")
            or os.getenv("HF_TOKEN")
        )
        if hf_api_token and len(hf_api_token) > 10 and not hf_api_token.startswith("YOUR_"):
            API_URL = "https://router.huggingface.co/v1/chat/completions"
            headers = {
                "Authorization": f"Bearer {hf_api_token}",
                "Content-Type": "application/json"
            }
            
            qwen_models = [
                "Qwen/Qwen2.5-72B-Instruct",
                "Qwen/Qwen2.5-Coder-32B-Instruct"
            ]

            for model_name in qwen_models:
                try:
                    response = requests.post(API_URL, headers=headers, json={
                        "model": model_name,
                        "messages": [
                            {"role": "system", "content": "You are a medical assistant. Provide a very brief, professional 2-sentence clinical summary for a doctor."},
                            {"role": "user", "content": f"Patient Name: {ticket.patient_name}\nTriage Score: {ticket.triage_score}\nCombos Selected: {ticket.combos_selected}\nPriority: {ticket.priority_level}"}
                        ],
                        "max_tokens": 60,
                        "temperature": 0.2
                    }, timeout=5)

                    if response.status_code == 200:
                        result = response.json()
                        choices = result.get("choices", [])
                        if choices and "message" in choices[0] and "content" in choices[0]["message"]:
                            summary = choices[0]["message"]["content"].strip()
                            return AISummaryResponse(summary=summary)
                except Exception as e:
                    print(f"[AI Summary] Error with {model_name}: {e}")

        # Offline local Qwen fallback before rule string
        try:
            from app.services.ai_voice.llm_brain import generate_llm_reply
            local_sum, _ = generate_llm_reply(
                system_prompt="You are a medical assistant. Give a brief 2-sentence clinical summary for the doctor.",
                history=[],
                user_message=f"Patient: {ticket.patient_name}, Dept: {ticket.department_name}, Priority: {ticket.priority_level}, Triage: {ticket.triage_score}, Combos: {ticket.combos_selected}",
                hf_token="",
                offline_only=True,
            )
            if local_sum:
                return AISummaryResponse(summary=local_sum)
        except Exception as local_err:
            print(f"[AI Summary] Local Qwen fallback error: {local_err}")

        # Rule fallback if API & local model fail
        return AISummaryResponse(summary=f"Patient {ticket.patient_name} requires attention for {ticket.combos_selected}. Triage level: {ticket.priority_level}.")

    finally:
        db.close()


class ParseIdentityRequest(BaseModel):
    text: str
    field: str  # "name" or "phone"

class ParseIdentityResponse(BaseModel):
    extracted: str

@router.post("/parse_identity", response_model=ParseIdentityResponse)
def parse_identity(request: ParseIdentityRequest):
    """Use AI to extract name or phone from natural language spoken text."""
    hf_api_token = (
        settings.CONFIG.get("hf_token")
        or settings.CONFIG.get("HF_TOKEN")
        or getattr(settings, "HF_TOKEN", "")
        or os.getenv("HF_API_TOKEN")
        or os.getenv("HUGGINGFACE_API_KEY")
        or os.getenv("HF_TOKEN")
    )

    if request.field == "name":
        system_prompt = (
            "Extract ONLY the person's full name from the input text. "
            "Output NOTHING else. No conversational filler, no punctuation. "
            "If the user spells it out or adds words like 'my name is', remove them.\n"
            "Examples:\n"
            "'my name is john wick' -> 'John Wick'\n"
            "'I am Alice' -> 'Alice'\n"
            "'john d o e' -> 'John Doe'"
        )
    else:
        system_prompt = (
            "Extract ONLY the 10-digit phone number from the text. "
            "Output NOTHING else. No spaces, no symbols."
        )

    if hf_api_token and len(hf_api_token) > 10 and not hf_api_token.startswith("YOUR_"):
        API_URL = "https://router.huggingface.co/v1/chat/completions"
        headers = {
            "Authorization": f"Bearer {hf_api_token}",
            "Content-Type": "application/json"
        }

        qwen_models = [
            "Qwen/Qwen2.5-72B-Instruct",
            "Qwen/Qwen2.5-Coder-32B-Instruct"
        ]

        for model_name in qwen_models:
            try:
                response = requests.post(API_URL, headers=headers, json={
                    "model": model_name,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": request.text}
                    ],
                    "max_tokens": 30,
                    "temperature": 0.1
                }, timeout=5)

                if response.status_code == 200:
                    result = response.json()
                    choices = result.get("choices", [])
                    if choices and "message" in choices[0] and "content" in choices[0]["message"]:
                        extracted = choices[0]["message"]["content"].strip()
                        if request.field == "phone":
                            import re
                            digits = re.sub(r"\D", "", extracted)
                            extracted = digits if len(digits) == 10 else ""
                        return ParseIdentityResponse(extracted=extracted)
            except Exception as e:
                print(f"[AI Parse Identity] Error with {model_name}: {e}")

    # Offline local Qwen fallback before regex fallback
    try:
        from app.services.ai_voice.llm_brain import generate_llm_reply
        local_ext, _ = generate_llm_reply(
            system_prompt=system_prompt,
            history=[],
            user_message=request.text,
            hf_token="",
            offline_only=True,
        )
        if local_ext:
            extracted = local_ext.strip().strip("'\"")
            if request.field == "phone":
                import re
                digits = re.sub(r"\D", "", extracted)
                if len(digits) == 10:
                    return ParseIdentityResponse(extracted=digits)
            elif extracted and len(extracted.split()) <= 5:
                return ParseIdentityResponse(extracted=extracted)
    except Exception as local_err:
        print(f"[AI Parse Identity] Local Qwen fallback error: {local_err}")

    # Fallback if both fail
    if request.field == "phone":
        import re
        digits = re.sub(r"\D", "", request.text)
        return ParseIdentityResponse(extracted=digits if len(digits) == 10 else "")
    return ParseIdentityResponse(extracted=request.text)
