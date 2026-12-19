FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends libsndfile1 libatomic1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY catalog.yaml ./

ENV DATA_DIR=/data CATALOG_PATH=/srv/catalog.yaml
VOLUME /data
EXPOSE 8000
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]
