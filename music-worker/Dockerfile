# The music worker: ACE-Step 1.5 behind a small HTTP service. Models download to /data on first use.
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends git ffmpeg libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

# The ACE-Step commit the worker was written against.
ARG ACESTEP_REF=2e59c9d00d62c86ddb3d3b779203a20663f001f7
RUN git init -q /opt/acestep && cd /opt/acestep \
    && git fetch -q --depth 1 https://github.com/ACE-Music/ACE-Step-1.5 "$ACESTEP_REF" && git checkout -q FETCH_HEAD

# ACE-Step pins CUDA 12.8 builds of PyTorch, which have no kernels for the GTX 1070. Install the CUDA 12.6
# builds of the same versions, then the rest of its dependencies without letting pip replace them.
RUN pip install --no-cache-dir torch==2.10.0 torchvision==0.25.0 torchaudio==2.10.0 \
    --index-url https://download.pytorch.org/whl/cu126
COPY requirements.py /tmp/
RUN python /tmp/requirements.py /opt/acestep/pyproject.toml > /tmp/requirements.txt \
    && printf 'torch==2.10.0\ntorchvision==0.25.0\ntorchaudio==2.10.0\n' > /tmp/constraints.txt \
    && pip install --no-cache-dir -c /tmp/constraints.txt -r /tmp/requirements.txt \
    && pip install --no-cache-dir --no-deps -e /opt/acestep

WORKDIR /srv
COPY app ./app

ENV ACESTEP_CHECKPOINTS_DIR=/data/checkpoints HF_HOME=/data/huggingface PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
EXPOSE 9001
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "9001"]
