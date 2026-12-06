import type { ConteudoCalculadora } from "./tipos";

/**
 * Conteúdo das calculadoras de serviço (reboco, muro, pintura, telhado, banheiro).
 * Os coeficientes citados são os do motor em src/lib/calc/engines.ts; o teste de SEO confere isso.
 * Nada aqui é pesquisa de preço: são estimativas por estado, como diz a página de metodologia.
 */
export type ConteudoServico = ConteudoCalculadora & { comoCalcular: string[] };

export const CONTEUDO_SERVICO: Record<string, ConteudoServico> = {
  reboco: {
    comoCalcular: [
      "Meça a largura e a altura de cada parede e multiplique. Para reboco nas duas faces, some as duas áreas.",
      "Informe a área total e o acabamento: liso (pronto para pintura) ou rústico/chapiscado.",
      "A calculadora estima cimento, areia, cal e aditivo pela área e soma a mão de obra por m² do seu estado.",
      "O resultado é uma faixa: 10% abaixo e 15% acima do total, para refletir variações de preço e de obra.",
    ],
    faq: [
      {
        pergunta: "Quanto de cimento e areia vai em 1 m² de reboco?",
        resposta:
          "O cálculo usa cerca de 10 kg de cimento e 0,03 m³ de areia por m², considerando uma camada de aproximadamente 2 cm já com perdas. São coeficientes preliminares, não o traço de um projeto: espessura, preparação e estado da parede mudam o consumo.",
      },
      {
        pergunta: "Reboco liso e reboco rústico têm preços diferentes?",
        resposta:
          "Na calculadora, sim: o acabamento rústico ou chapiscado usa um fator de 0,85 sobre a mão de obra do liso, porque exige menos etapas. Na prática o valor combinado depende de cada profissional.",
      },
      {
        pergunta: "A calculadora mostra o preço do reboco na minha cidade?",
        resposta:
          "Não. A estimativa usa fatores internos por estado, aplicados igualmente a todas as cidades do estado, e não há pesquisa de preços local. Use como ponto de partida e peça orçamentos para comparar.",
      },
      {
        pergunta: "O reboco já considera o chapisco e a pintura?",
        resposta:
          "Não. A conta cobre cimento, areia, cal, aditivo e mão de obra do reboco. Pintura tem calculadora própria, e preparação especial de parede, como remoção de reboco antigo, deve ser combinada com o profissional.",
      },
    ],
    dicas: [
      "Desconte vãos grandes (portas e janelas) da área para a estimativa não ficar inflada.",
      "Paredes muito irregulares gastam mais argamassa; peça ao profissional uma visita antes de fechar o valor.",
    ],
  },
  muro: {
    comoCalcular: [
      "Informe o comprimento total e a altura do muro, em metros.",
      "Escolha o material: bloco de concreto ou tijolo cerâmico.",
      "A calculadora multiplica comprimento por altura e estima peças, cimento, areia, vergalhão e concreto de cinta e colunas por m².",
      "A mão de obra usa o valor por m² do estado, com fator maior para tijolo cerâmico.",
    ],
    faq: [
      {
        pergunta: "Quantos blocos ou tijolos por m² de muro?",
        resposta:
          "A conta usa 13 blocos de concreto de 14 × 19 × 39 cm por m², ou 16,7 tijolos cerâmicos de 14 × 19 × 29 cm por m², considerando junta de 1 cm. O mesmo número aparece na calculadora de tijolos e blocos, que permite escolher outras peças.",
      },
      {
        pergunta: "O que está incluído na estimativa do muro?",
        resposta:
          "Peças, cimento, areia, vergalhão e concreto para a cinta e as colunas, mais a mão de obra. Inclui fundação corrida simples. O reboco das duas faces não está incluído: use a calculadora de reboco.",
      },
      {
        pergunta: "Terreno em declive muda a conta?",
        resposta:
          "Muda. Terreno acidentado pode exigir sapatas e fundação mais robusta, o que a estimativa não prevê. Peça avaliação no local para esse caso.",
      },
      {
        pergunta: "Qual altura de muro posso informar?",
        resposta:
          "A calculadora aceita de 0,5 a 4 m. Muros mais altos que as alturas usuais pedem projeto estrutural e as regras de posturas do município, que não são tratadas aqui.",
      },
    ],
    dicas: [
      "Informe a altura que será construída, sem contar a profundidade da fundação.",
      "Confirme com a prefeitura se há exigência de recuo, altura máxima ou alvará para muro de divisa.",
    ],
  },
  pintura: {
    comoCalcular: [
      "Some a área das paredes a pintar e desconte portas e janelas, se quiser mais precisão.",
      "Informe o número de demãos (a maioria dos serviços usa 2) e o tipo de tinta.",
      "Litros de tinta = área × demãos ÷ 10, pois a conta considera 1 litro para cerca de 10 m² por demão. Depois converte em latas de 18 litros.",
      "Soma selador, massa e material de preparação, e a mão de obra por m² e por demão.",
    ],
    faq: [
      {
        pergunta: "Quantos litros de tinta preciso por m²?",
        resposta:
          "A calculadora considera que 1 litro rende cerca de 10 m² por demão, dentro da faixa usual de tintas acrílicas. Para 60 m² com 2 demãos, são 12 litros, ou uma lata de 18 litros. O rendimento real está na embalagem do produto que você escolher.",
      },
      {
        pergunta: "Quantas demãos de tinta devo dar?",
        resposta:
          "O valor inicial é 2. Parede nova, cor muito diferente da anterior ou com muitas correções pode exigir uma demão a mais. A calculadora aceita de 1 a 3.",
      },
      {
        pergunta: "A estimativa inclui selador e massa corrida?",
        resposta:
          "Sim, como itens de preparação: 1 galão de selador de 3,6 litros para cada 120 m² e 1 saco de massa de 25 kg para cada 40 m², arredondados para cima, além de um kit de lixas, fita, lonas e rolos.",
      },
      {
        pergunta: "Qual a diferença entre os tipos de tinta na calculadora?",
        resposta:
          "O tipo econômico, standard ou premium/acrílica muda o fator aplicado ao preço da tinta e à mão de obra. A diferença real de rendimento e durabilidade vem da marca e da linha do produto.",
      },
    ],
    dicas: [
      "Compre a tinta de um mesmo lote para toda a área, evitando diferença de tom entre latas.",
      "Para teto e paredes, calcule separadamente se as tintas forem diferentes.",
    ],
  },
  telhado: {
    comoCalcular: [
      "Informe a área da casa em planta, em m². É a projeção horizontal, sem a inclinação.",
      "A calculadora multiplica essa área por 1,06 para chegar à área inclinada, com inclinação média de 35%.",
      "Escolha o tipo de telha: fibrocimento, cerâmica ou metálica/sanduíche.",
      "Estima telhas, caibros, ripas, manta de subcobertura e fixadores, e soma a mão de obra por m².",
    ],
    faq: [
      {
        pergunta: "Como a calculadora chega à área do telhado?",
        resposta:
          "Multiplica a área da casa em planta por 1,06, que é a raiz de (1 + 0,35²): o fator de uma inclinação média de 35%. Beirais e perdas não entram e devem ser medidos à parte. Para uma conta mais detalhada, use a calculadora de telhas.",
      },
      {
        pergunta: "Quantas telhas cerâmicas por m²?",
        resposta:
          "A conta usa 16 telhas cerâmicas por m² de telhado. Telhas de fibrocimento e metálicas são calculadas por chapa e por m², conforme o tipo escolhido.",
      },
      {
        pergunta: "A estimativa inclui a estrutura do telhado?",
        resposta:
          "Inclui caibros e ripas. Terças, tesouras e estrutura metálica alteram o custo e precisam de projeto: não estão na conta.",
      },
      {
        pergunta: "Posso usar a calculadora para reformar só uma parte do telhado?",
        resposta:
          "Pode: informe só a área em planta da parte que será refeita. Telhados com trechos de inclinações diferentes ficam mais precisos se calculados parte por parte.",
      },
    ],
    dicas: [
      "Antes de comprar a telha, confira com o fabricante a inclinação mínima do modelo.",
      "Peça ao profissional uma visita para avaliar o madeiramento existente: reaproveitar ou trocar muda bastante o total.",
    ],
  },
  banheiro: {
    comoCalcular: [
      "Informe a área do banheiro, em m², e o padrão de acabamento: simples, médio ou alto padrão.",
      "A calculadora estima revestimentos, louças e metais, tubulações, impermeabilizante e argamassa, proporcionais à área e ao padrão.",
      "Soma a mão de obra de uma reforma completa por m², também ajustada ao padrão e ao estado.",
      "O resultado é uma faixa de valores: 10% abaixo e 15% acima do total estimado.",
    ],
    faq: [
      {
        pergunta: "O que a estimativa de reforma de banheiro inclui?",
        resposta:
          "Uma reforma completa: demolição, hidráulica, impermeabilização, revestimento e louças. A parte elétrica e o box de vidro não estão incluídos.",
      },
      {
        pergunta: "Como o padrão de acabamento muda o valor?",
        resposta:
          "O padrão aplica um multiplicador sobre materiais e mão de obra: 0,8 no simples, 1 no médio e 1,6 no alto padrão. Esses fatores são premissas da calculadora, e o valor real depende dos produtos que você escolher.",
      },
      {
        pergunta: "Por que o valor muda de um estado para outro?",
        resposta:
          "Porque a calculadora aplica um fator por estado à mão de obra e um índice de custo de construção, o CUB, aos materiais. Não é pesquisa de preço da sua cidade: use como ponto de partida e compare com orçamentos.",
      },
      {
        pergunta: "Preciso impermeabilizar o banheiro?",
        resposta:
          "A impermeabilização é prevista na reforma completa e está na estimativa. A especificação do sistema e da altura de subida nas paredes deve ser definida por quem executa, conforme o produto.",
      },
    ],
    dicas: [
      "Defina louças e metais antes do orçamento final: são o item que mais varia entre padrões.",
      "Se houver infiltração, peça uma avaliação técnica antes de fechar o valor.",
    ],
  },
};
