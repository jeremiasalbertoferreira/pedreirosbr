"use client";

import Link from "next/link";
import { MateriaisParaObra } from "./MateriaisParaObra";
import type { MaterialBusca } from "../lib/monetizacao/afiliados";
import type { ConfigMonetizacao } from "../lib/monetizacao/config";

const AFILIADOS_INATIVO: ConfigMonetizacao["afiliados"] = { mercadoLivre: null, amazon: null, ativo: false };

/**
 * Bloco discreto "Sua lista de materiais" na confirmação do pedido no site (fase 18). Fica ABAIXO do botão de
 * confirmar no WhatsApp, sem cor de destaque, para não competir com ele. Reutiliza MateriaisParaObra (mostra a
 * lista mesmo sem afiliado) e oferece o link "Guardar a lista" para a página pública /lista/[codigo].
 */
export function ListaConfirmacao({ codigo, materiais, afiliados, calculadora }: {
  codigo: string;
  materiais: MaterialBusca[];
  afiliados?: ConfigMonetizacao["afiliados"];
  calculadora: string;
}) {
  if (materiais.length === 0) return null;
  return (
    <div className="mt-4">
      <MateriaisParaObra
        materiais={materiais}
        afiliados={afiliados ?? AFILIADOS_INATIVO}
        calculadora={calculadora}
        titulo="Sua lista de materiais"
        mostrarSemAfiliado
      />
      <p className="mt-3 text-sm">
        <Link href={`/lista/${codigo}`} className="font-semibold text-accent-dark underline">Guardar a lista</Link>
        <span className="text-ink-soft"> — abra quando quiser para conferir com o profissional e comparar preços.</span>
      </p>
    </div>
  );
}
