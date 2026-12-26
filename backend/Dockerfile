FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000

WORKDIR /app
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt "psycopg[binary]==3.3.11"

COPY . /app
RUN chmod +x /app/backend/start.sh

EXPOSE 8000
CMD ["/app/backend/start.sh"]
