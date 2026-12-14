import { NextRequest, NextResponse } from "next/server";
import { getCidade } from "../../../lib/data/cidades";
import { corpoPublico, limitar, limitarPorIp, normalizarWhatsApp, CONSENT_VERSION_PROFISSIONAL } from "../../../lib/public-request";
import { criarVerificacao } from "../../../lib/verification";
import { buscarIndicadorPorSlug } from "../../../lib/creditos";

export async function POST(req: NextRequest) {
  try {
    const body = await corpoPublico(req);
    const nome = String(body.nome ?? "").trim().slice(0, 120);
    const whatsapp = normalizarWhatsApp(body.whatsapp);
    const city = typeof body.territorySlug === "string" ? getCidade(body.territorySlug) : undefined;
    if (nome.length < 2 || !whatsapp || !city || body.consent !== true || body.consentVersion !== CONSENT_VERSION_PROFISSIONAL) {
      return NextResponse.json({ ok: false, error: "Preencha nome, telefone, cidade e confirme os termos." }, { status: 400 });
    }
    if (!await limitarPorIp(req, "professional", 20) || !await limitar(`professional:${whatsapp}`)) return NextResponse.json({ ok: false, error: "Muitas tentativas. Aguarde uma hora." }, { status: 429 });
    // Opt-in opcional de receber contatos de clientes: só é verdadeiro quando a caixa (desmarcada por padrão) foi marcada.
    const recebePedidos = body.recebePedidos === true;
    // Indicação (fase 12): link /para-pedreiros?indicado_por=<slug>. Resolve o slug do indicador para o id
    // na entrada (sem expor dados); self-indicação pelo mesmo telefone é descartada aqui. O crédito só é
    // concedido quando ESTE profissional publicar o perfil (verification grava o vínculo; creditos.ts credita).
    let indicadoPorId: string | undefined;
    if (typeof body.indicadoPor === "string" && body.indicadoPor.trim()) {
      const indicador = await buscarIndicadorPorSlug(body.indicadoPor);
      if (indicador && indicador.whatsapp !== whatsapp) indicadoPorId = indicador.id;
    }
    // Recrutamento (fase 17): ref do convite ao candidato (código curto, sem id interno nem dado do cliente).
    // Vincula o candidato ao cadastro na confirmação (best-effort). Parâmetro inválido é ignorado sem erro.
    const ref = typeof body.ref === "string" && /^[a-f0-9]{6,16}$/.test(body.ref.trim()) ? body.ref.trim() : undefined;
    // Grava a versão aceita no próprio pedido: um link legado ainda válido não vira aceite da versão nova.
    const verificationUrl = await criarVerificacao("PROFESSIONAL", whatsapp, { nome, territorySlug: city.slug, recebePedidos, consentVersion: CONSENT_VERSION_PROFISSIONAL, ...(indicadoPorId ? { indicadoPorId } : {}), ...(ref ? { ref } : {}) });
    // Nenhum cadastro é alterado antes de receber confirmação assinada da Meta do próprio telefone.
    return NextResponse.json({ ok: true, verificationUrl });
  } catch {
    return NextResponse.json({ ok: false, error: "Não foi possível preparar a confirmação. Tente novamente." }, { status: 400 });
  }
}
