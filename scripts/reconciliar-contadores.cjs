#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- script CJS executado direto pelo Node. */
/**
 * Reconciliação de Territory.leads com a tabela Lead.
 *
 * Semântica de Territory.leads: quantidade de pessoas (telefones distintos) com
 * pedido válido na cidade, desde sempre. Pedido válido = telefone confirmado
 * (verifiedAt), repasse autorizado (consentAt) e estado de quem pediu profissional
 * (ESTADOS_PEDIDO_VALIDO). Ficam fora: PENDING_VERIFICATION, NOT_REQUESTED (só
 * pediu cópia), REVOKED (SAIR) e DUPLICATE. EXPIRED (passou do prazo sem destino)
 * conta no histórico, mas nunca é entregue. É uso interno; nunca é exibido.
 * A lista de estados espelha src/lib/pedidos.ts (há teste de paridade).
 *
 * Uso:
 *   node scripts/reconciliar-contadores.cjs            # só mostra (dry-run)
 *   node scripts/reconciliar-contadores.cjs --aplicar  # grava, numa transação
 *
 * Nunca imprime telefone, nome, conteúdo nem a URL do banco.
 */
const ESTADOS_PEDIDO_VALIDO = ['WAITING_PROFESSIONAL', 'QUEUED', 'DELIVERED', 'REVIEW', 'EXPIRED'];

async function pessoas(prisma, where) {
  return (await prisma.lead.findMany({ where, distinct: ['whatsapp'], select: { whatsapp: true } })).length;
}

async function reconciliar(prisma, { aplicar = false } = {}) {
  const territorios = await prisma.territory.findMany({ select: { slug: true, leads: true }, orderBy: { slug: 'asc' } });
  const linhas = [];
  for (const t of territorios) {
    const depois = await pessoas(prisma, {
      territorySlug: t.slug, verifiedAt: { not: null }, consentAt: { not: null }, deliveryState: { in: ESTADOS_PEDIDO_VALIDO },
    });
    linhas.push({ slug: t.slug, antes: t.leads, depois, diferenca: depois - t.leads });
  }
  const divergentes = linhas.filter(l => l.diferenca !== 0);
  const totais = {
    somaTerritoryLeads: territorios.reduce((s, t) => s + t.leads, 0),
    linhasLead: await prisma.lead.count(),
    validos: await prisma.lead.count({ where: { verifiedAt: { not: null }, consentAt: { not: null }, deliveryState: { in: ESTADOS_PEDIDO_VALIDO } } }),
    soCopia: await prisma.lead.count({ where: { deliveryState: 'NOT_REQUESTED' } }),
    pendentes: await prisma.lead.count({ where: { deliveryState: 'PENDING_VERIFICATION' } }),
    revogados: await prisma.lead.count({ where: { deliveryState: 'REVOKED' } }),
    duplicados: await prisma.lead.count({ where: { deliveryState: 'DUPLICATE' } }),
    expirados: await prisma.lead.count({ where: { deliveryState: 'EXPIRED' } }),
  };
  if (aplicar && divergentes.length) {
    await prisma.$transaction(divergentes.map(l => prisma.territory.update({ where: { slug: l.slug }, data: { leads: l.depois } })));
  }
  return { linhas, divergentes: divergentes.length, totais, aplicado: aplicar && divergentes.length > 0 };
}

function imprimir({ linhas, divergentes, totais, aplicado }, aplicar) {
  const largura = Math.max(6, ...linhas.map(l => l.slug.length));
  console.log(`${'cidade'.padEnd(largura)} | antes | depois | diferença`);
  for (const l of linhas) {
    console.log(`${l.slug.padEnd(largura)} | ${String(l.antes).padStart(5)} | ${String(l.depois).padStart(6)} | ${l.diferenca > 0 ? '+' : ''}${l.diferenca}`);
  }
  console.log('');
  console.log(`Soma de Territory.leads: ${totais.somaTerritoryLeads}`);
  console.log(`Linhas na tabela Lead: ${totais.linhasLead} (válidos: ${totais.validos}; só cópia: ${totais.soCopia}; ` +
    `aguardando confirmação: ${totais.pendentes}; revogados: ${totais.revogados}; repetidos: ${totais.duplicados}; expirados: ${totais.expirados})`);
  console.log(`Cidades com diferença: ${divergentes}`);
  if (aplicado) console.log('Gravado: Territory.leads atualizado nas cidades com diferença.');
  else if (aplicar) console.log('Nada a gravar.');
  else console.log('Nada foi gravado. Use --aplicar para gravar.');
}

module.exports = { ESTADOS_PEDIDO_VALIDO, reconciliar };

if (require.main === module) {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  const aplicar = process.argv.includes('--aplicar');
  reconciliar(prisma, { aplicar })
    .then(r => imprimir(r, aplicar))
    .catch(err => {
      // Só o código/nome do erro (ex.: P1001): nunca a mensagem, que pode conter a URL do banco.
      const codigo = String((err && (err.code || err.name)) || 'desconhecido').replace(/[^A-Za-z0-9_]/g, '');
      console.error(`Falha na reconciliação (código ${codigo}; detalhes omitidos para não expor dados).`);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
