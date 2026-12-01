# The scanned-document index (app.py) and the scan renderer (make_scans.py). Synthetic data only.
FROM python:3.12-slim-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng poppler-utils fonts-urw-base35 fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir pillow==13.0.0 "psycopg[binary]==3.3.9" fastembed==0.9.1 anthropic==2.8.0
WORKDIR /app
COPY app.py make_scans.py ./
# The embedding model is downloaded once into the models volume.
CMD ["python", "-u", "app.py"]
