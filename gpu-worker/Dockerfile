# Only the app code goes here, so this builds in seconds. Python, PyTorch and the model libraries come from the base
# image (Dockerfile.base), which is rebuilt only when the dependencies change.
ARG BASE=lhamacorp/tts-gpu-worker:base
FROM ${BASE}

WORKDIR /srv
COPY app ./app
COPY models.yaml ./

ENV MODELS_CONFIG=/srv/models.yaml
EXPOSE 9000
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "9000"]
