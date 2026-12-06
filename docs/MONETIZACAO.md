# Monetização: AdSense, afiliados e medição

Tudo isto nasce **desligado**. Sem variável de ambiente, o site não carrega script de terceiros, não mostra anúncio, não mostra bloco de afiliado, não mostra banner de cookies e não grava medição. Fazer o deploy deste código não muda nada para o visitante, exceto: conteúdo novo nas calculadoras (explicações e perguntas frequentes), a política de cookies, as atualizações de privacidade e termos, e a seção "em números" nas páginas de cidade.

## Variáveis de ambiente

Todas são lidas no **build** (as páginas são estáticas). No Coolify: marcar como variável de build **e** de runtime; vale no próximo deploy. A única rota que lê no momento do pedido é `/ads.txt`.

| Variável | Padrão | Efeito |
|---|---|---|
| `ADSENSE_ENABLED` | `false` | Liga os anúncios. Só vale com as duas variáveis abaixo preenchidas e válidas. |
| `NEXT_PUBLIC_ADSENSE_CLIENT` | vazio | ID do editor (`ca-pub-…`). Com ele válido: `/ads.txt` passa a responder, e a meta `google-adsense-account` entra no `<head>` (verificação do site), mesmo com `ADSENSE_ENABLED=false`. |
| `NEXT_PUBLIC_ADSENSE_SLOT` | vazio | ID numérico do bloco de anúncio responsivo. |
| `AFILIADO_ML_MATT_TOOL` / `AFILIADO_ML_MATT_WORD` | vazio | Mercado Livre. Precisa dos dois. Copiar de um link gerado no painel de afiliados. |
| `AFILIADO_AMAZON_TAG` | vazio | Tag do Programa de Associados da Amazon (aceita também `TAG_AMAZON`). |
| `MEDICAO_ORIGEM_ENABLED` | `false` | Liga a medição de origem e cliques e o banner de consentimento correspondente. |

Valores inválidos são ignorados (o recurso fica desligado), nunca quebram a página.

## O que cada peça faz

- **Anúncio (`AdSlot`)**: só aparece em calculadoras, depois dos blocos de texto, longe do formulário e do resultado (o botão "Calcular" e o resultado ficam no topo; o anúncio vem depois de "Como a conta é feita"/"Exemplo" e depois das perguntas frequentes). Nunca na home, nas páginas de cidade, em formulários nem em páginas noindex. O espaço é reservado (altura mínima) só depois do aceite, e antes de o anúncio chegar, para não haver salto de layout. Sem aceite de publicidade, nada é renderizado nem carregado.
- **Banner de consentimento (LGPD)**: aparece só se anúncio ou medição estiverem ligados. "Recusar opcionais" é tão visível quanto "Aceitar tudo". Escolha guardada no navegador por 180 dias; o rodapé tem "Preferências de cookies" para mudar. Retirar o aceite de publicidade recarrega a página.
- **Afiliados**: após calcular, o bloco "Materiais para esta obra" lista os materiais da própria conta, com links de **busca** no Mercado Livre e na Amazon (`rel="sponsored nofollow noopener noreferrer"`), e o aviso de afiliado no próprio bloco. Sem tag configurada, o bloco não existe.
- **Medição**: três eventos (`visita` uma vez por sessão com utm/referrer, `clique_afiliado`, `anuncio_exibido`), gravados em `EventoTrafego` (migration 0011, aditiva). Sem cookie, sem IP, sem identificador, só depois do aceite de medição, com limite por origem. Apagados após 13 meses pelo job interno.
- **Cliques em anúncio**: o Google não deixa o site ver cliques dentro do anúncio. Cliques e receita ficam no relatório do AdSense; aqui medimos só "anúncio exibido".

## Como ler a medição (SQL, somente leitura)

```sql
-- Visitas por origem, últimos 30 dias (só quem aceitou a medição)
SELECT coalesce(origem, referrerHost, 'direto') AS origem, count(*)
FROM "EventoTrafego" WHERE tipo = 'visita' AND "createdAt" > now() - interval '30 days'
GROUP BY 1 ORDER BY 2 DESC;

-- Cliques em afiliado por parceiro e calculadora
SELECT parceiro, calculadora, count(*) FROM "EventoTrafego"
WHERE tipo = 'clique_afiliado' AND "createdAt" > now() - interval '30 days' GROUP BY 1, 2 ORDER BY 3 DESC;
```

Como só conta quem aceitou, os números são uma **amostra** (não o total de visitas). Para o total, use o Search Console e os relatórios do AdSense/afiliados.

## Passo a passo para ligar (nenhum item é feito por este PR)

1. **Search Console**: conferir quais cidades têm clique/impressão e decidir o modo de `SEO_NOINDEX_CIDADES` (ver `docs/OPERACAO.md`). Fazer isso **antes** de pedir o AdSense.
2. **AdSense**: cadastrar o site, pegar o `ca-pub-…`, criar um bloco de anúncio responsivo e pegar o ID. Preencher `NEXT_PUBLIC_ADSENSE_CLIENT` primeiro (gera `/ads.txt` e a meta de verificação), pedir a revisão, e só depois de aprovado preencher `NEXT_PUBLIC_ADSENSE_SLOT` e `ADSENSE_ENABLED=true`.
3. **Afiliados**: cadastro no programa de afiliados do Mercado Livre e no Programa de Associados da Amazon (exigem cadastro em nome do titular; a Amazon pode exigir vendas qualificadas nos primeiros 180 dias para manter a conta). Preencher as variáveis.
4. **Medição**: `MEDICAO_ORIGEM_ENABLED=true` junto com a ativação dos anúncios ou dos afiliados.
5. **Textos**: revisar os textos marcados abaixo.
6. Redeploy e conferir: `/ads.txt`, o banner, uma calculadora, o bloco de materiais e a política de cookies.

Para desligar tudo: esvaziar as variáveis e redeploy. Nada no banco precisa ser desfeito; a tabela `EventoTrafego` pode ser removida com `DROP TABLE "EventoTrafego";`.

## Textos para revisão (pt-BR, rascunho)

- `/politica-de-privacidade`: seção "Cookies, publicidade, afiliados e medição" (comentário `REVISAR` no código) e a frase do fornecedor.
- `/politica-de-cookies`: página nova inteira (tabelas, prazos de 180 dias e 13 meses, texto sobre o Google).
- `/termos`: parágrafo sobre publicidade e links de afiliados.
- Aviso de afiliado (`AVISO_AFILIADO` em `src/lib/monetizacao/afiliados.ts`), inclusive a frase "Como Associado da Amazon, ganhamos com compras qualificadas" (conferir a redação exigida no contrato da Amazon).
- Banner de cookies (`src/components/ConsentimentoCookies.tsx`).
- Perguntas frequentes e dicas: `src/lib/quantidades/conteudo.ts` e `src/lib/conteudo/servicos.ts`. Nenhum preço ou estatística externa foi usado; uma exceção a conferir: os intervalos de espelho e piso da ABNT NBR 9050 citados em "escada".

## Riscos e limites conhecidos

- **Mercado Livre**: o programa de afiliados prefere links gerados pelo painel e, segundo material de terceiros, links de página de busca podem não gerar comissão. Os parâmetros `matt_tool`/`matt_word` não são documentados oficialmente. Esta versão usa busca por ser o que dá para montar sem catálogo; se não render, o próximo passo é trocar por links de produtos específicos escolhidos à mão.
- **Amazon**: a busca com `tag=` é aceita pelo programa. A Amazon exige o aviso de associado perto dos links (já incluído).
- **Consentimento**: banner próprio, sem plataforma de gestão certificada (CMP). Para o público do Brasil e anúncios, isso é o que a LGPD pede; se o site passar a receber tráfego da União Europeia, do Reino Unido ou da Suíça, o Google exige uma CMP certificada para anúncios personalizados.
- **Dados**: a medição é amostra (só quem aceitou) e não é auditável como analytics completo.
