FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends sox libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv
COPY constraints.txt requirements.txt ./
RUN pip install --no-cache-dir -c constraints.txt torch torchaudio --index-url https://download.pytorch.org/whl/cu126 \
    && pip install --no-cache-dir -c constraints.txt -r requirements.txt

COPY app ./app
COPY models.yaml ./

ENV DATA_DIR=/data MODELS_CONFIG=/srv/models.yaml HF_HOME=/root/.cache/huggingface
VOLUME /data
EXPOSE 8000
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]
