# PedreirosBR — build enxuto para Coolify
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:24-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Noindex controlado das cidades: decidido no build (páginas estáticas). Sem valor = off.
ARG SEO_NOINDEX_CIDADES
ARG SEO_NOINDEX_CIDADES_LISTA
ARG SEO_INDEX_CIDADES_SEMPRE
# Monetização (tudo desligado sem valor): páginas estáticas leem estas variáveis no build. Ver docs/MONETIZACAO.md.
ARG ADSENSE_ENABLED
ARG NEXT_PUBLIC_ADSENSE_CLIENT
ARG NEXT_PUBLIC_ADSENSE_SLOT
ARG AFILIADO_ML_MATT_TOOL
ARG AFILIADO_ML_MATT_WORD
ARG AFILIADO_AMAZON_TAG
ARG MEDICAO_ORIGEM_ENABLED
# Prisma client gerado em build; migrate roda no start
RUN npx prisma generate && npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# node_modules completo do builder: garante CLI do prisma + client gerado + deps transitivas
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/scripts/run-jobs.cjs ./scripts/run-jobs.cjs
# Reconciliação de contadores (dry-run por padrão): node scripts/reconciliar-contadores.cjs [--aplicar]
COPY --from=builder /app/scripts/reconciliar-contadores.cjs ./scripts/reconciliar-contadores.cjs

USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

# Aplica migrations e sobe o servidor standalone (CLI prisma chamada direto — sem .bin/npx)
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && node server.js"]
