import type { ConteudoCalculadora } from "../conteudo/tipos";

/**
 * Perguntas frequentes e dicas de cada calculadora de quantidade.
 *
 * Regras de escrita (o teste confere os números citados contra a própria calculadora):
 *  - cada resposta explica a CONTA desta página; nada de preço, estatística ou promessa sem fonte;
 *  - número citado aqui tem que sair da fórmula ou dos valores iniciais do formulário;
 *  - o texto é diferente em cada página: nenhuma resposta é copiada de outra calculadora.
 */
export const CONTEUDO_QUANTIDADE: Record<string, ConteudoCalculadora> = {
  "tijolos-e-blocos": {
    faq: [
      {
        pergunta: "Quantos tijolos ou blocos entram em 1 m² de parede?",
        resposta:
          "Depende do tamanho da peça e da junta. Cada peça ocupa o seu tamanho mais a junta de argamassa: um bloco de 19 × 19 cm com junta de 1 cm ocupa 20 × 20 cm, e cabem 25 por m². Um bloco cerâmico de 9 × 19 × 29 cm assentado com a face de 29 × 19 cm à vista ocupa 30 × 20 cm, e cabem cerca de 16,7 por m². Um bloco de concreto de 14 × 19 × 39 cm ocupa 40 × 20 cm: 12,5 por m².",
      },
      {
        pergunta: "Preciso descontar portas e janelas da área da parede?",
        resposta:
          "Sim, informe a área dos vãos no campo próprio: a calculadora subtrai esse valor da área da parede antes de multiplicar pelas peças por m². Quem prefere não descontar vãos pequenos, para cobrir recortes, pode deixar zero e aumentar a margem de perdas.",
      },
      {
        pergunta: "Qual margem de perdas usar em tijolo e bloco?",
        resposta:
          "A conta começa em 5%. Parede com muitos recortes, peças que quebram no transporte ou obra com pouca prática de assentamento justificam um valor maior. A margem é só um ponto de partida: combine a quantidade final com o fornecedor e com quem vai assentar.",
      },
      {
        pergunta: "Por que a argamassa da calculadora é menor do que a que eu gasto na obra?",
        resposta:
          "Porque a conta mostra o volume das juntas cheias, que é o mínimo teórico. Na obra, a argamassa também preenche irregularidades, cai no chão e sobra na masseira. Chapisco e reboco da parede não entram aqui.",
      },
    ],
    dicas: [
      "Confira a medida real da peça com o seu fornecedor: blocos com o mesmo nome comercial podem variar alguns milímetros entre fabricantes, e isso muda as peças por m².",
      "Calcule cada parede separadamente quando as alturas forem diferentes, e some os resultados no fim.",
      "Peça as peças de uma vez só: lotes diferentes podem ter tonalidade e medidas levemente diferentes.",
    ],
  },
  concreto: {
    faq: [
      {
        pergunta: "Como calcular os metros cúbicos de concreto de uma laje, piso ou calçada?",
        resposta:
          "Multiplique comprimento × largura × espessura, com a espessura em metros. Nos valores iniciais, 5 m × 4 m × 10 cm é 5 × 4 × 0,10 = 2 m³; com 5% de margem para perdas, 2,1 m³. É o volume que se informa ao fornecedor de concreto usinado.",
      },
      {
        pergunta: "Quantos sacos de cimento vão em 1 m³ de concreto?",
        resposta:
          "Depende do traço e da resistência pedida no projeto. A calculadora parte de 350 kg de cimento por m³, o que dá 7 sacos de 50 kg, e deixa o consumo editável. Concreto de maior resistência leva mais cimento: use o valor do projeto ou do responsável técnico.",
      },
      {
        pergunta: "Como calcular o concreto de um pilar redondo ou de uma broca?",
        resposta:
          "Escolha o formato circular e informe diâmetro e altura. O volume é π × (diâmetro ÷ 2)² × altura, com o diâmetro em metros. Informe também quantas peças iguais existem, para a conta multiplicar.",
      },
      {
        pergunta: "Por que somar uma margem ao volume de concreto?",
        resposta:
          "Fôrmas que abrem um pouco, sobras na caçamba ou na bomba e pequenas diferenças de espessura sempre existem. A margem de 5% cobre isso. Concreto usinado é vendido por m³ inteiro ou fracionado conforme a usina, então confirme a regra de arredondamento dela.",
      },
    ],
    dicas: [
      "Meça a espessura nas fôrmas já montadas: 1 cm a mais numa área de 100 m² são 1 m³ de concreto a mais.",
      "Para concreto usinado, além do volume, o projeto indica a resistência e a consistência pedidas à usina. A calculadora não define nenhuma das duas.",
      "Areia e brita ficam de fora porque dependem do traço. Se for virar concreto na obra, peça o traço ao responsável pelo projeto.",
    ],
  },
  "pisos-e-azulejos": {
    faq: [
      {
        pergunta: "Quanto de piso ou azulejo devo comprar a mais?",
        resposta:
          "A calculadora começa em 10% de margem para recortes, que é o usual no assentamento reto. No assentamento em diagonal costuma-se usar 15%, porque há mais cortes. Ambientes cheios de recortes, como banheiros pequenos, pedem uma margem maior.",
      },
      {
        pergunta: "Como converter metros quadrados em caixas?",
        resposta:
          "Divida a área a comprar pelos m² impressos na caixa e arredonde para cima. Com os valores iniciais, 20 m² mais 10% dão 22 m²; com caixas de 2,5 m², são 8,8 caixas, ou seja, 9 caixas.",
      },
      {
        pergunta: "Como a calculadora estima o rejunte?",
        resposta:
          "Pelo volume das juntas: soma comprimento e largura da peça, multiplica pela espessura da peça, pela largura da junta e pela densidade do rejunte, e divide pela área da peça. Peças grandes e juntas finas gastam menos rejunte por m². É uma estimativa: a embalagem do rejunte traz o rendimento do produto.",
      },
      {
        pergunta: "Como calcular o rodapé?",
        resposta:
          "Informe o perímetro do cômodo menos a largura das portas. A conta soma a margem e divide pelo comprimento da peça usada no rodapé, que aqui é o mesmo da peça de piso. Se o rodapé for de outro material, use o comprimento dele numa conta à parte.",
      },
    ],
    dicas: [
      "Calcule cada cômodo separadamente e some as caixas: assim a margem de cada ambiente fica realista.",
      "Guarde algumas peças da mesma caixa para reposição: modelos saem de linha e o lote seguinte pode ter outro tom.",
      "A argamassa colante depende do produto e do tipo de peça. Siga a indicação do fabricante da peça e da argamassa.",
    ],
  },
  telhas: {
    faq: [
      {
        pergunta: "Por que a área do telhado é maior que a área da casa?",
        resposta:
          "Por dois motivos: o beiral aumenta a área em planta, e a inclinação faz a superfície real ser maior que a projeção horizontal. Com 30% de inclinação, a área em planta é multiplicada por 1,044. Quanto mais inclinado, maior o fator.",
      },
      {
        pergunta: "Quantas telhas por m² preciso?",
        resposta:
          "Depende do modelo. Valores usuais de catálogo: telhas romana e portuguesa, cerca de 16 por m²; americana, cerca de 12; de concreto, cerca de 10,5; colonial do tipo capa e canal, cerca de 26. Use o número do fabricante da telha que você escolheu.",
      },
      {
        pergunta: "Como saber a inclinação do meu telhado?",
        resposta:
          "A inclinação em porcentagem é a altura dividida pela distância horizontal, vezes 100. Um telhado que sobe 30 cm a cada 1 m na horizontal tem 30%. A calculadora de inclinação de telhado converte entre porcentagem e graus.",
      },
      {
        pergunta: "Existe inclinação mínima para cada telha?",
        resposta:
          "Sim, e varia com o modelo e o fabricante. Telhas diferentes pedem inclinações diferentes para escoar a água sem infiltrar. Consulte a recomendação do fabricante antes de definir a altura da cumeeira.",
      },
    ],
    dicas: [
      "Telhado com águas de inclinações diferentes: calcule cada parte separadamente e some.",
      "Peça as telhas já com a cumeeira do mesmo modelo, para o acabamento combinar.",
      "Calhas, rufos e madeiramento não estão nesta conta: peça a lista ao profissional que for executar.",
    ],
  },
  "inclinacao-de-telhado": {
    faq: [
      {
        pergunta: "Como transformar a inclinação do telhado de porcentagem para graus?",
        resposta:
          "Calcula-se o arco tangente da inclinação em forma decimal. Por exemplo, 30% (0,30) equivale a 16,7°, e 100% equivale a 45°. A calculadora faz a conversão e mostra os dois valores.",
      },
      {
        pergunta: "O que é a distância horizontal da cumeeira ao beiral?",
        resposta:
          "É a distância, medida na horizontal, entre a linha da cumeeira (o ponto mais alto) e o ponto onde o telhado termina na parede. Num telhado de duas águas iguais, é metade da largura coberta.",
      },
      {
        pergunta: "Como medir a inclinação de um telhado que já existe?",
        resposta:
          "Marque 1 metro na horizontal, com um nível apoiado sobre as ripas ou caibros, e meça quantos centímetros o telhado sobe nesse trecho: o número em centímetros é a inclinação em porcentagem.",
      },
      {
        pergunta: "Qual inclinação devo usar?",
        resposta:
          "Depende do modelo de telha e das condições do local. O fabricante informa a inclinação mínima do produto; abaixo dela, a água pode voltar por baixo das telhas.",
      },
    ],
    dicas: [
      "Use o fator de conversão da última linha do resultado para transformar a área em planta em área real de telhado.",
      "Com o pé-direito e a altura da cumeeira definidos, escolha o modo 'altura da cumeeira' para descobrir a inclinação resultante.",
    ],
  },
  escada: {
    faq: [
      {
        pergunta: "O que é a regra de Blondel para escadas?",
        resposta:
          "É uma regra prática de conforto: duas vezes a altura do espelho mais a profundidade do piso deve ficar perto de 64 cm (costuma-se trabalhar entre 63 e 65 cm). Com espelho de 17,5 cm, o piso fica com 64 − 35 = 29 cm.",
      },
      {
        pergunta: "Como calcular o número de degraus?",
        resposta:
          "Divida a altura total de piso a piso pelo espelho desejado e arredonde para o número inteiro mais próximo. Depois recalcule o espelho dividindo a altura pelo número de degraus, para todos ficarem iguais. Com 280 cm e espelho desejado de 17,5 cm, são 16 degraus de 17,5 cm.",
      },
      {
        pergunta: "Qual é a altura ideal do espelho?",
        resposta:
          "A norma de acessibilidade ABNT NBR 9050 indica espelhos de 16 a 18 cm e pisos de 28 a 32 cm em rotas acessíveis. Para escadas de uso coletivo ou com exigências legais, consulte a norma vigente e um profissional habilitado.",
      },
      {
        pergunta: "Quanto espaço a escada ocupa na planta?",
        resposta:
          "O comprimento em planta é o número de pisos (um a menos que o de espelhos) vezes a profundidade do piso, porque o último espelho chega ao pavimento de cima. A calculadora mostra esse comprimento.",
      },
    ],
    dicas: [
      "Todos os degraus de um lance devem ter a mesma altura: diferenças de poucos milímetros causam tropeços.",
      "Meça a altura de piso a piso com os acabamentos já considerados (piso final), não só a laje bruta.",
    ],
  },
  "metros-quadrados": {
    faq: [
      {
        pergunta: "Como calcular os metros quadrados de um cômodo?",
        resposta:
          "Multiplique o comprimento pela largura, em metros. Um cômodo de 5 m por 4 m tem 20 m². Para formas diferentes, escolha o formato na calculadora.",
      },
      {
        pergunta: "Como calcular os metros quadrados de uma parede para pintar ou azulejar?",
        resposta:
          "Multiplique o comprimento pela altura e desconte a área das portas e janelas. Some todas as paredes do ambiente para chegar à área total do serviço.",
      },
      {
        pergunta: "Como calcular a área de um cômodo em L?",
        resposta:
          "Divida o cômodo em dois retângulos, calcule a área de cada um e some. A calculadora tem o formato em L pronto: informe comprimento e largura de cada retângulo.",
      },
      {
        pergunta: "Como medir um terreno que não é retangular?",
        resposta:
          "Divida o terreno em triângulos, retângulos e trapézios, calcule cada área e some. Para escritura ou registro, vale a área da matrícula, medida por profissional habilitado; a conta desta página serve para planejar obra e compra de material.",
      },
    ],
    dicas: [
      "Meça duas vezes e anote as medidas em metros com duas casas decimais antes de digitar.",
      "Use o campo de área a descontar para portas, janelas e qualquer trecho que não vai receber o serviço.",
    ],
  },
  drywall: {
    faq: [
      {
        pergunta: "Quantas chapas de drywall são necessárias por m² de parede?",
        resposta:
          "Depende do tamanho da chapa e do número de faces. Uma chapa de 1,20 × 2,40 m tem 2,88 m², o que dá cerca de 0,35 chapa por m² de uma face, e cerca de 0,69 por m² em parede com duas faces, antes da margem de recortes.",
      },
      {
        pergunta: "Qual o espaçamento entre os montantes?",
        resposta:
          "A calculadora aceita 60 cm ou 40 cm. O fabricante do sistema define o espaçamento conforme a altura da parede, o tipo de chapa e o uso. Espaçamento menor deixa a parede mais rígida e pede mais montantes.",
      },
      {
        pergunta: "Como a calculadora conta montantes e guias?",
        resposta:
          "Montantes: comprimento da parede dividido pelo espaçamento, arredondado para cima, mais um para fechar a ponta. Guias: duas vezes o comprimento (piso e teto) dividido pelo comprimento da barra.",
      },
      {
        pergunta: "Preciso descontar portas e janelas?",
        resposta:
          "Sim, informe a área dos vãos. Lembre que o vão de porta pede reforço na estrutura, que esta calculadora não inclui; confirme a solução com o fabricante do sistema.",
      },
    ],
    dicas: [
      "Compare dois tamanhos de chapa na calculadora: o desperdício por recorte muda a quantidade final.",
      "Parafusos, fita, massa e lã isolante não entram na conta. Peça a lista completa ao instalador.",
    ],
  },
  "areia-brita-e-terra": {
    faq: [
      {
        pergunta: "Como calcular quantos metros cúbicos de areia ou brita preciso?",
        resposta:
          "Multiplique comprimento × largura × espessura da camada, com a espessura em metros. Nos valores iniciais, 5 m × 4 m × 5 cm são 1 m³; com 10% de margem, 1,1 m³.",
      },
      {
        pergunta: "Quantas latas de 18 litros cabem em 1 m³?",
        resposta:
          "1 m³ tem 1.000 litros, o que dá cerca de 55,6 latas de 18 litros. A calculadora arredonda para cima e também converte para carrinhos de mão, cuja capacidade você pode ajustar.",
      },
      {
        pergunta: "Quanto pesa 1 m³ de areia, brita ou terra?",
        resposta:
          "A calculadora usa cerca de 1,5 t/m³ para areia, 1,45 t/m³ para brita e 1,2 t/m³ para terra solta. O valor real muda com a umidade e a granulometria, então serve só como ordem de grandeza para combinar o frete.",
      },
      {
        pergunta: "Por que somar uma margem ao volume?",
        resposta:
          "Em aterro, o material acomoda e ocupa menos volume depois de espalhado e compactado; em qualquer serviço há perdas no transporte e na aplicação. A margem de 10% é um ponto de partida: ajuste conforme a orientação de quem vai executar.",
      },
    ],
    dicas: [
      "Areia úmida incha: o mesmo peso ocupa mais volume. Combine com o fornecedor se a venda é por m³ ou por tonelada.",
      "Para o frete, confira a capacidade da caçamba do caminhão, que costuma ser informada em m³.",
    ],
  },
  contrapiso: {
    faq: [
      {
        pergunta: "Como calcular o volume de argamassa do contrapiso?",
        resposta:
          "Multiplique a área pela espessura média, em metros, e some a margem de perdas. Com 20 m² e 3 cm de espessura, o volume é 20 × 0,03 = 0,6 m³; com 5% de margem, cerca de 0,63 m³.",
      },
      {
        pergunta: "Como calcular o caimento do contrapiso?",
        resposta:
          "Multiplique o caimento em porcentagem pela distância entre o ponto alto e o baixo, em metros: o resultado é o desnível em centímetros. Com 1% em 3 m, o desnível é de 3 cm, e a espessura no ponto mais alto é a mínima mais esses 3 cm.",
      },
      {
        pergunta: "Por que a calculadora usa a espessura média?",
        resposta:
          "Quando o caimento é uniforme em uma direção, o volume equivale ao de uma camada com a média entre a espessura mínima e a máxima. Para ralo central, com caimento em várias direções, o volume real é um pouco menor que o desta conta.",
      },
      {
        pergunta: "Qual espessura de contrapiso devo informar?",
        resposta:
          "A espessura mínima vem do projeto e do tipo de contrapiso. A calculadora começa em 3 cm só como valor inicial de exemplo; use a especificação de quem projeta ou executa a obra.",
      },
    ],
    dicas: [
      "Marque o nível de referência nas paredes antes de calcular: ele define a espessura mínima real.",
      "Se a laje for irregular, meça a espessura em vários pontos e use a média como espessura mínima.",
    ],
  },
  "forro-pvc": {
    faq: [
      {
        pergunta: "Quantas réguas de forro de PVC preciso para o cômodo?",
        resposta:
          "A calculadora divide a dimensão perpendicular às réguas pela largura útil da régua para achar o número de fileiras. Se a régua é maior que o vão, ela corta cada régua em pedaços inteiros e descarta a sobra; se é menor, considera emenda.",
      },
      {
        pergunta: "Em que sentido instalar as réguas?",
        resposta:
          "A escolha depende da estrutura, da estética e do tamanho das réguas à venda. Teste os dois sentidos na calculadora: a quantidade de réguas pode mudar bastante, porque muda o aproveitamento das sobras.",
      },
      {
        pergunta: "Como calcular o rodaforro?",
        resposta:
          "Pelo perímetro do cômodo: duas vezes a soma do comprimento e da largura, dividido pelo comprimento da barra de rodaforro, arredondado para cima. Com 4 m × 3 m, o perímetro é 14 m.",
      },
      {
        pergunta: "A largura da régua é a que está escrita na caixa?",
        resposta:
          "Use a largura útil, que é a que fica à mostra depois do encaixe. Ela costuma ser um pouco menor que a largura total da régua: confira a especificação do fabricante.",
      },
    ],
    dicas: [
      "Cômodos fora de esquadro pedem margem maior, porque os cortes nas pontas aumentam.",
      "Estrutura de sustentação, cantoneiras e parafusos não estão na conta: peça ao instalador.",
    ],
  },
  cerca: {
    faq: [
      {
        pergunta: "Como calcular quantos mourões a cerca precisa?",
        resposta:
          "Divida o comprimento da cerca pela distância entre mourões, arredonde para cima e some um para fechar a ponta. Com 50 m e mourões a cada 2,5 m, são 20 vãos e 21 mourões.",
      },
      {
        pergunta: "Como calcular a quantidade de arame?",
        resposta:
          "Multiplique o comprimento da cerca pelo número de fios e some a margem de perdas. Com 50 m e 5 fios, são 250 m; com 5% de margem, 263 m. Depois divida pelo comprimento do rolo para saber quantos rolos comprar.",
      },
      {
        pergunta: "E se a cerca for de tela?",
        resposta:
          "A tela cobre a altura inteira, então a conta usa só o comprimento da cerca, com margem, dividido pelo comprimento do rolo. Tela costuma vir em rolos mais curtos que o arame: confira o produto.",
      },
      {
        pergunta: "O que acontece se a cerca fecha uma área e volta ao ponto de partida?",
        resposta:
          "O mourão extra da ponta passa a sobrar, porque o último vão encontra o primeiro mourão. Desconte um mourão do resultado nesse caso.",
      },
    ],
    dicas: [
      "Mourões de canto e de portão costumam ser mais reforçados: considere-os à parte.",
      "Esticadores, escoras de canto e grampos não entram na conta.",
    ],
  },
};
