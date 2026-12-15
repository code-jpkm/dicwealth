# Runs the platform on any host (choose an India region: AWS Mumbai, Azure Pune, Google Mumbai or Delhi,
# DigitalOcean Bangalore). Set the variables from .env.example in the host's settings; never bake .env into the image.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
# eSpeak NG reads the lesson podcasts aloud when there is no model key (English, Hindi, Bengali)
RUN apt-get update && apt-get install -y --no-install-recommends espeak-ng && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=3000 TZ=Asia/Kolkata
COPY --from=build /app ./
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/auth/me').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
