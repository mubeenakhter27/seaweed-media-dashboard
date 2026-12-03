# Seaweed image dashboard

NestJS + React + MongoDB. The public VM only exposes **80** and **443**. The app talks to SeaweedFS S3 on the internal network (`10.10.30.101:8333`).

Useful AWS CLI commands: see `SEAWEED_COMMANDS.txt`.

## Deploy on the dashboard VM

```bash
cd seaweedS3
cp .env.example .env
nano .env   # set S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, S3_ENDPOINT
sudo docker compose up -d --build
```

Open `http://YOUR_PUBLIC_IP/` (port 80). Port 443 uses a self-signed cert unless you put real files in `certs/fullchain.pem` and `certs/privkey.pem`.

## APIs

- `GET /api/health`
- `GET /api/images`
- `POST /api/images/upload` — multipart form: `file`, optional `name`, `data`
- `POST /api/images/base64` — JSON for Postman
- `GET /api/images/:id/file` — streams the object from SeaweedFS
- `DELETE /api/images/:id`

Postman example:

```json
{
  "name": "from-postman",
  "data": "any extra text",
  "imageBase64": "data:image/jpeg;base64,/9j/4AAQ..."
}
```

All S3 settings come from `.env`.
# seaweed-media-dashboard
