FROM python:3.13-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY extractor ./extractor
RUN useradd --create-home app
USER app
# Render (and most hosts) set PORT; default to 8000 locally.
CMD ["sh", "-c", "uvicorn extractor.app:app --host 0.0.0.0 --port ${PORT:-8000}"]
