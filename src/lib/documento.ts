/**
 * Dígitos verificadores de CPF (11) e CNPJ (14). Recebe somente dígitos.
 * Um documento que não confere nunca chega ao processador de pagamentos:
 * evita reservar a vaga da cidade com um dado que a cobrança vai recusar.
 */
function digito(base: string, pesos: number[]): number {
  const soma = pesos.reduce((s, peso, i) => s + Number(base[i]) * peso, 0);
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

export function cpfValido(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const d1 = digito(cpf, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = digito(cpf, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  return d1 === Number(cpf[9]) && d2 === Number(cpf[10]);
}

export function cnpjValido(cnpj: string): boolean {
  if (!/^\d{14}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const d1 = digito(cnpj, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = digito(cnpj, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return d1 === Number(cnpj[12]) && d2 === Number(cnpj[13]);
}

export function cpfCnpjValido(documento: string): boolean {
  return documento.length === 11 ? cpfValido(documento) : cnpjValido(documento);
}
