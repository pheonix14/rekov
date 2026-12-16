FROM ghcr.io/ggerganov/llama.cpp:server-b4909

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates curl && \
    pip3 install --no-cache-dir huggingface_hub && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
ARG HF_MODEL_REPO=Qwen/Qwen2.5-3B-Instruct-GGUF
ARG HF_MODEL_FILE=qwen2.5-3b-instruct-q4_k_m.gguf

RUN python3 -c "from huggingface_hub import hf_hub_download; hf_hub_download(repo_id='${HF_MODEL_REPO}', filename='${HF_MODEL_FILE}', local_dir='/models')"

EXPOSE 7860
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s CMD curl -sf http://127.0.0.1:7860/health || exit 1

ENTRYPOINT ["/app/llama-server"]
CMD ["-m", "/models/qwen2.5-3b-instruct-q4_k_m.gguf", "--host", "0.0.0.0", "--port", "7860", "-c", "2048", "-t", "2", "--alias", "qwen2.5-3b-instruct"]
