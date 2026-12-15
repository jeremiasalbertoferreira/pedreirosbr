import type { FaqItem } from "./tipos";

/**
 * Kits de materiais por serviço (fase 18): páginas indexáveis /materiais/[servico] que listam o que é preciso
 * para o serviço, em três grupos — Materiais, Ferramentas e EPI. É SERVIÇO (ajuda a planejar a compra), não venda.
 *
 * REGRA DE OURO: todo consumo citado é o da PRÓPRIA calculadora (coeficientes de src/lib/calc/engines.ts e das
 * conversões de src/lib/monetizacao/materiais.ts). Nada de estatística externa inventada. Ao mudar um coeficiente
 * no motor, atualize o texto aqui e o teste de monetização confere a coerência onde dá.
 *
 * Os `termo` de busca seguem os mesmos de src/lib/monetizacao/materiais.ts, para os links de loja baterem com
 * os das calculadoras. A etiqueta do Mercado Livre por página usa o mesmo mecanismo ETIQUETA_POR_CALCULADORA
 * (a chave é o slug do serviço), então nada extra é preciso aqui.
 */
export type KitItem = {
  /** rótulo exibido */
  nome: string;
  /** nome curto do botão ("Ver <curto> no Mercado Livre") */
  curto: string;
  /** termo de busca na loja */
  termo: string;
  /** consumo/observação (texto) — só nos materiais, citando a constante da calculadora */
  consumo?: string;
};

export type KitMateriais = {
  /** slug do serviço; igual ao da calculadora (/calculadoras/[servico]) */
  servico: string;
  nome: string;
  titulo: string;
  descricao: string;
  h1: string;
  intro: string;
  materiais: KitItem[];
  ferramentas: KitItem[];
  epi: KitItem[];
  faq: FaqItem[];
};

const EPI_COMUM: KitItem[] = [
  { nome: "Luvas de proteção", curto: "luvas", termo: "luva de proteção obra" },
  { nome: "Óculos de proteção", curto: "óculos", termo: "óculos de proteção" },
  { nome: "Botina de segurança", curto: "botina", termo: "botina de segurança" },
  { nome: "Máscara contra poeira", curto: "máscara", termo: "máscara respiratória poeira pff2" },
];

const KITS: Record<string, KitMateriais> = {
  reboco: {
    servico: "reboco",
    nome: "Reboco",
    titulo: "Kit de reboco: materiais, ferramentas e EPI por m²",
    descricao: "O que comprar para rebocar parede: cimento, areia, cal e aditivo pelo consumo por m² da calculadora, mais ferramentas e EPI.",
    h1: "O que é preciso para rebocar uma parede",
    intro: "Lista de materiais, ferramentas e equipamentos de proteção para o reboco. Os consumos por m² são os mesmos da calculadora de reboco; use-a para a quantidade exata da sua obra.",
    materiais: [
      { nome: "Cimento CP II (saco de 50 kg)", curto: "cimento", termo: "cimento CP II 50kg", consumo: "cerca de 10 kg por m² (0,2 saco de 50 kg por m²), em camada de ~2 cm já com perdas" },
      { nome: "Areia média lavada", curto: "areia média", termo: "areia média lavada 20kg", consumo: "cerca de 0,03 m³ por m²" },
      { nome: "Cal hidratada (saco de 20 kg)", curto: "cal hidratada", termo: "cal hidratada 20kg", consumo: "cerca de 2 kg por m²" },
      { nome: "Impermeabilizante para argamassa", curto: "impermeabilizante", termo: "impermeabilizante para argamassa", consumo: "cerca de 0,05 L por m²" },
    ],
    ferramentas: [
      { nome: "Colher de pedreiro", curto: "colher de pedreiro", termo: "colher de pedreiro" },
      { nome: "Desempenadeira", curto: "desempenadeira", termo: "desempenadeira pvc" },
      { nome: "Régua de alumínio para sarrafear", curto: "régua de alumínio", termo: "régua de alumínio pedreiro" },
      { nome: "Prumo e nível", curto: "prumo e nível", termo: "nível prumo pedreiro" },
      { nome: "Masseira ou caixa de massa", curto: "masseira", termo: "masseira argamassa" },
    ],
    epi: EPI_COMUM,
    faq: [
      { pergunta: "Quanto de material vai por m² de reboco?", resposta: "A calculadora usa cerca de 10 kg de cimento e 0,03 m³ de areia por m², mais cal e aditivo, considerando uma camada de aproximadamente 2 cm já com perdas. São coeficientes preliminares; espessura e estado da parede mudam o consumo." },
      { pergunta: "O kit já inclui a pintura?", resposta: "Não. O kit cobre o reboco. Para pintar, veja o kit e a calculadora de pintura. O chapisco e a preparação da parede devem ser combinados com o profissional." },
      { pergunta: "Preciso de todos os EPIs da lista?", resposta: "O equipamento de proteção depende da obra, mas luvas, óculos, botina e máscara contra poeira são o básico para trabalhar com argamassa e corte." },
    ],
  },
  muro: {
    servico: "muro",
    nome: "Muro",
    titulo: "Kit de muro: blocos, cimento, areia, vergalhão e ferramentas",
    descricao: "O que comprar para levantar um muro: blocos ou tijolos, cimento, areia, vergalhão e concreto de cinta e colunas pelo consumo por m² da calculadora, mais ferramentas e EPI.",
    h1: "O que é preciso para levantar um muro",
    intro: "Lista de materiais, ferramentas e EPI para o muro. Os consumos por m² são os mesmos da calculadora de muro; use-a para a quantidade exata, escolhendo bloco de concreto ou tijolo cerâmico.",
    materiais: [
      { nome: "Blocos de concreto 14 × 19 × 39 cm", curto: "blocos de concreto", termo: "bloco de concreto 14x19x39", consumo: "cerca de 13 por m² (com tijolo cerâmico 14 × 19 × 29 cm são ~16,7 por m²)" },
      { nome: "Cimento CP II (saco de 50 kg)", curto: "cimento", termo: "cimento CP II 50kg", consumo: "cerca de 0,55 saco por m² (assentamento), mais o cimento do concreto de cinta e colunas" },
      { nome: "Areia média lavada", curto: "areia média", termo: "areia média lavada 20kg", consumo: "cerca de 0,08 m³ por m²" },
      { nome: "Vergalhão 8 mm (barra de 12 m)", curto: "vergalhão", termo: "vergalhão 8mm 12m", consumo: "cerca de 3,5 m de aço por m² (cinta e pilaretes)" },
      { nome: "Brita 1 (saco de 20 kg)", curto: "brita 1", termo: "brita 1 20kg", consumo: "para o concreto da cinta e das colunas (~0,015 m³ de concreto por m²; a quantidade de brita é uma fração disso, conforme o traço)" },
    ],
    ferramentas: [
      { nome: "Colher de pedreiro", curto: "colher de pedreiro", termo: "colher de pedreiro" },
      { nome: "Linha de pedreiro e prumo", curto: "linha e prumo", termo: "linha de pedreiro prumo" },
      { nome: "Nível de bolha ou mangueira de nível", curto: "nível", termo: "nível de bolha pedreiro" },
      { nome: "Betoneira ou masseira", curto: "masseira", termo: "masseira argamassa" },
      { nome: "Carrinho de mão", curto: "carrinho de mão", termo: "carrinho de mão obra" },
    ],
    epi: EPI_COMUM,
    faq: [
      { pergunta: "Quantos blocos por m² de muro?", resposta: "A calculadora usa 13 blocos de concreto de 14 × 19 × 39 cm por m², ou 16,7 tijolos cerâmicos de 14 × 19 × 29 cm por m², considerando junta de 1 cm. A calculadora de tijolos e blocos permite escolher outras peças." },
      { pergunta: "O muro já inclui o reboco das faces?", resposta: "Não. A conta e o kit cobrem a alvenaria, a cinta e as colunas, com fundação corrida simples. Para rebocar as duas faces, use o kit e a calculadora de reboco." },
      { pergunta: "O concreto da cinta e das colunas vem pronto?", resposta: "Em muros pequenos é comum virar na obra, por isso o kit sugere brita (a areia e o cimento já estão na lista). A quantidade de brita depende do traço do concreto. Em obras maiores o concreto usinado pode compensar; combine com o profissional." },
    ],
  },
  pintura: {
    servico: "pintura",
    nome: "Pintura",
    titulo: "Kit de pintura: tinta, selador, massa e ferramentas por m²",
    descricao: "O que comprar para pintar: tinta, selador, massa corrida e material de preparação pelo consumo por m² da calculadora, mais rolos, pincéis e EPI.",
    h1: "O que é preciso para pintar uma parede",
    intro: "Lista de materiais, ferramentas e EPI para a pintura. Os rendimentos são os mesmos da calculadora de pintura; use-a para a quantidade exata conforme a área e o número de demãos.",
    materiais: [
      { nome: "Tinta acrílica (lata de 18 L)", curto: "tinta", termo: "tinta acrílica 18l", consumo: "1 litro rende cerca de 10 m² por demão (uma lata de 18 L ≈ 180 m² por demão)" },
      { nome: "Selador acrílico (galão de 3,6 L)", curto: "selador", termo: "selador acrílico 3,6l", consumo: "cerca de 1 galão de 3,6 L para cada 120 m²" },
      { nome: "Massa corrida (saco de 25 kg)", curto: "massa corrida", termo: "massa corrida 25kg", consumo: "cerca de 1 saco de 25 kg para cada 40 m²" },
      { nome: "Rolo, fita crepe, lixa e lona", curto: "kit de pintura", termo: "kit pintura rolo fita crepe lixa lona" },
    ],
    ferramentas: [
      { nome: "Rolo de lã e bandeja", curto: "rolo e bandeja", termo: "rolo de lã bandeja pintura" },
      { nome: "Pincéis e trincha", curto: "pincéis", termo: "trincha pincel pintura" },
      { nome: "Espátula e desempenadeira para massa", curto: "espátula", termo: "espátula desempenadeira massa corrida" },
      { nome: "Lixadeira ou lixa com suporte", curto: "lixa", termo: "lixa parede suporte" },
    ],
    epi: [
      { nome: "Luvas de proteção", curto: "luvas", termo: "luva de proteção obra" },
      { nome: "Óculos de proteção", curto: "óculos", termo: "óculos de proteção" },
      { nome: "Máscara contra poeira e respingos", curto: "máscara", termo: "máscara respiratória poeira pff2" },
      { nome: "Touca e macacão descartável", curto: "macacão", termo: "macacão descartável pintura" },
    ],
    faq: [
      { pergunta: "Quantos litros de tinta por m²?", resposta: "A calculadora considera que 1 litro rende cerca de 10 m² por demão, dentro da faixa usual de tintas acrílicas. Para 60 m² com 2 demãos, são 12 litros (uma lata de 18 L). O rendimento real está na embalagem." },
      { pergunta: "Preciso de selador e massa corrida?", resposta: "Em parede nova ou com correções, sim. A calculadora estima 1 galão de selador de 3,6 L para cada 120 m² e 1 saco de massa de 25 kg para cada 40 m², arredondados para cima." },
      { pergunta: "Quantas demãos devo dar?", resposta: "O valor usual é 2. Parede nova, cor muito diferente ou com muitas correções pode pedir uma demão a mais. A calculadora aceita de 1 a 3 demãos." },
    ],
  },
  telhado: {
    servico: "telhado",
    nome: "Telhado",
    titulo: "Kit de telhado: telhas, madeiramento, manta e ferramentas",
    descricao: "O que comprar para o telhado: telhas, caibros, ripas, manta de subcobertura e fixadores pelo consumo por m² da calculadora, mais ferramentas e EPI.",
    h1: "O que é preciso para fazer um telhado",
    intro: "Lista de materiais, ferramentas e EPI para o telhado. Os consumos por m² são os mesmos da calculadora de telhado (que usa inclinação média de 35%); para a inclinação e o beiral da sua obra, a calculadora de telhas detalha a quantidade de telhas.",
    materiais: [
      { nome: "Telhas cerâmicas", curto: "telha cerâmica", termo: "telha cerâmica", consumo: "cerca de 16 telhas cerâmicas por m² de telhado (fibrocimento e metálica têm contagem própria)" },
      { nome: "Caibros de madeira", curto: "caibros", termo: "caibro madeira", consumo: "cerca de 2 m por m² (caibros a cada ~50 cm)" },
      { nome: "Ripas de madeira", curto: "ripas", termo: "ripa madeira", consumo: "cerca de 3 m por m² (ripas a cada ~33 cm)" },
      { nome: "Manta de subcobertura", curto: "manta de subcobertura", termo: "manta subcobertura telhado", consumo: "cerca de 1 m² por m² de telhado" },
      { nome: "Parafusos, pregos e fixadores", curto: "fixadores", termo: "parafuso telhado madeira" },
    ],
    ferramentas: [
      { nome: "Martelo e marreta", curto: "martelo", termo: "martelo marreta obra" },
      { nome: "Serrote ou serra para madeira", curto: "serra", termo: "serra circular madeira" },
      { nome: "Furadeira e parafusadeira", curto: "furadeira", termo: "furadeira parafusadeira" },
      { nome: "Trena e esquadro", curto: "trena", termo: "trena esquadro obra" },
      { nome: "Linha e nível", curto: "linha e nível", termo: "linha de pedreiro nível" },
    ],
    epi: [
      { nome: "Cinto de segurança para trabalho em altura", curto: "cinto de segurança", termo: "cinturão de segurança trabalho em altura" },
      { nome: "Capacete", curto: "capacete", termo: "capacete de segurança" },
      { nome: "Luvas de proteção", curto: "luvas", termo: "luva de proteção obra" },
      { nome: "Botina de segurança", curto: "botina", termo: "botina de segurança" },
    ],
    faq: [
      { pergunta: "Quantas telhas por m²?", resposta: "A calculadora usa cerca de 16 telhas cerâmicas por m² de telhado. Telhas de fibrocimento e metálicas são contadas por chapa ou por m², conforme o tipo. A calculadora de telhas detalha por modelo e inclinação." },
      { pergunta: "Como a inclinação muda a quantidade?", resposta: "A área do telhado é maior que a da planta. A calculadora de telhado usa uma inclinação média de 35% (fator 1,06); se a sua inclinação ou o beiral forem diferentes, a calculadora de telhas recalcula a área e a quantidade de telhas." },
      { pergunta: "A estrutura (terças e tesouras) está no kit?", resposta: "Não. O kit considera caibros, ripas, manta e fixadores. Terças, tesouras e estrutura metálica mudam o custo e precisam de projeto; consulte um profissional." },
    ],
  },
};

export const KITS_LISTA = Object.values(KITS);

/** Só chaves PRÓPRIAS do mapa (slug inexistente ou herdado de Object.prototype → undefined, nunca 500). */
export const getKit = (servico: string): KitMateriais | undefined =>
  Object.prototype.hasOwnProperty.call(KITS, servico) ? KITS[servico] : undefined;

export const temKitDeMateriais = (servico: string): boolean =>
  Object.prototype.hasOwnProperty.call(KITS, servico);
