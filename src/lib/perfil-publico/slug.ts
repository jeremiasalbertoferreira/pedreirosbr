import { randomBytes } from "node:crypto";

const ALFABETO = "abcdefghjkmnpqrstuvwxyz23456789"; // sem 0/o/1/l/i, para ditar por telefone sem confusão

export function slugPerfilValido(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length >= 3 && slug.length <= 80;
}

function pedaco(n: number): string {
  const bytes = randomBytes(n);
  return Array.from(bytes, (b) => ALFABETO[b % ALFABETO.length]).join("");
}

/**
 * Endereço público sorteado: primeiro nome + código aleatório (ex.: "joao-k7m2p").
 * Não usa o telefone nem o id do cadastro, e não é sequencial: ninguém descobre perfis por tentativa.
 */
export function gerarSlugPerfil(nome: string): string {
  const primeiro = nome.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/\s+/)
    .map((p) => p.replace(/[^a-z]/g, "")).find((p) => p.length >= 2) ?? "pedreiro";
  return `${primeiro.slice(0, 24)}-${pedaco(5)}`;
}
