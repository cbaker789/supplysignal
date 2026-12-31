FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --create-home appuser
COPY server.py .
USER appuser
ENV EXTRACTOR_HOST=0.0.0.0 EXTRACTOR_PORT=8091
EXPOSE 8091
CMD ["python", "server.py"]
