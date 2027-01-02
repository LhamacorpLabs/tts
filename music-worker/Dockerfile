# The music worker: MiniMax-Music3 behind a small HTTP service. Models download to /data on first start.
FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends git libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir torch==2.10.0 --index-url https://download.pytorch.org/whl/cu126
# MiniMax-Music3 is not in a diffusers release yet: this is the commit its model card names.
RUN pip install --no-cache-dir "git+https://github.com/huggingface/diffusers@dafe3733fcfdbf3c48915fe77be3aef65b5d6a2d" \
    transformers==5.24.1 accelerate==1.16.0 bitsandbytes==0.51.0 \
    "fastapi>=0.168.4" "uvicorn[standard]>=0.58.0" "soundfile>=0.14.0"

WORKDIR /srv
COPY app ./app

ENV HF_HOME=/data/huggingface PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
EXPOSE 9001
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "9001"]
