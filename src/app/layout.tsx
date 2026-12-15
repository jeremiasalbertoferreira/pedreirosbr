import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Archivo, Inter } from "next/font/google";
import "./globals.css";
import { getOficioAtivo, SITE_URL } from "../oficios";
import { JsonLd } from "../components/JsonLd";
import { ConsentimentoCookies } from "../components/ConsentimentoCookies";
import { MedicaoTrafego } from "../components/MedicaoTrafego";
import { PreferenciasCookiesLink } from "../components/PreferenciasCookiesLink";
import { lerConfigMonetizacao } from "../lib/monetizacao/config";

const archivo = Archivo({
  subsets: ["latin"],
  variable: "--font-archivo",
  weight: ["500", "700", "800", "900"],
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const oficio = getOficioAtivo();
const monetizacao = lerConfigMonetizacao();

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${oficio.nomePlural}BR — Calculadoras de obra e estimativas por estado`,
    template: `%s | ${oficio.nomePlural}BR`,
  },
  description:
    "Calcule grátis materiais e mão de obra de reboco, muro, pintura, telhado e banheiro. Estimativas preliminares por estado, metodologia transparente e orçamento em PDF.",
  openGraph: { siteName: `${oficio.nomePlural}BR`, locale: "pt_BR", type: "website" },
  // Prévia grande no Twitter/X e apps que a seguem; a imagem vem dos arquivos opengraph-image (F03/F21).
  twitter: { card: "summary_large_image" },
  robots: { index: true, follow: true },
  // Só confirma ao Google de quem é o site (aprovação do AdSense). Não carrega script nem grava cookie.
  ...(monetizacao.adsense.client ? { other: { "google-adsense-account": monetizacao.adsense.client } } : {}),
};

// Viewport acessível (fase 14): largura do dispositivo e escala inicial 1, sem nunca travar o
// zoom do usuário (não restringimos a escala máxima) — WCAG 1.4.4/1.4.10. themeColor na cor do papel.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#FAF6EF",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`${archivo.variable} ${inter.variable}`}>
      <body className="min-h-screen antialiased">
        <a href="#conteudo" className="sr-only fixed left-4 top-4 z-[100] rounded-lg bg-ink p-3 text-white focus:not-sr-only">Pular para o conteúdo</a>
        <JsonLd data={{
          "@context": "https://schema.org", "@type": "Organization",
          "@id": `${SITE_URL}/#organizacao`, name: "PedreirosBR",
          legalName: "JEAFEX Tecnologia Ltda.", url: SITE_URL,
          email: "contato@jeafex.com.br",
        }} />
        <div className="relative z-10">
          {/* Cabeçalho de 1 linha no mobile (≤ 56 px): logo + CTA de cliente "Calcular obra" + menu.
              As ferramentas do pedreiro (orçamento em PDF, criar perfil) ficam em "Sou pedreiro". F04. */}
          <header className="sticky top-0 z-50 border-b border-ink/10 bg-paper/90 backdrop-blur">
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-2">
              <Link href="/" className="font-display text-xl font-black tracking-tight text-ink">
                PEDREIROS<span className="text-accent">BR</span>
                <span className="ml-1 align-middle text-xs font-medium text-ink-soft">.com.br</span>
              </Link>
              {/* Navegação inline no desktop */}
              <nav aria-label="Navegação principal" className="hidden items-center gap-1 text-sm font-medium sm:flex">
                <Link href="/calculadoras" className="flex min-h-11 items-center rounded-xl px-3 py-2 text-ink-soft transition hover:bg-accent-soft hover:text-accent-dark">
                  Preços e calculadoras
                </Link>
                <Link href="/para-pedreiros" className="flex min-h-11 items-center rounded-xl px-3 py-2 text-ink-soft transition hover:bg-accent-soft hover:text-accent-dark">
                  Sou pedreiro
                </Link>
                <Link href="/calculadoras" className="flex min-h-11 items-center rounded-xl bg-accent px-4 py-2 font-semibold text-white transition hover:bg-accent-dark">
                  Calcular obra
                </Link>
              </nav>
              {/* Menu no mobile: botão sempre em 1 linha; painel por <details>, sem JS */}
              <div className="flex items-center gap-2 sm:hidden">
                <Link href="/calculadoras" className="flex min-h-11 items-center rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white transition hover:bg-accent-dark">
                  Calcular obra
                </Link>
                <details className="group relative">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center rounded-xl border border-line px-3 py-2 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
                    Menu
                  </summary>
                  <nav aria-label="Menu" className="absolute right-0 z-50 mt-2 w-60 rounded-2xl border border-line bg-paper p-2 shadow-[0_8px_24px_rgba(28,25,23,0.18)]">
                    <Link href="/calculadoras" className="flex min-h-12 items-center rounded-xl px-3 py-2 text-ink transition hover:bg-accent-soft hover:text-accent-dark">Calcular obra</Link>
                    <Link href="/para-pedreiros" className="flex min-h-12 items-center rounded-xl px-3 py-2 text-ink transition hover:bg-accent-soft hover:text-accent-dark">Sou pedreiro</Link>
                    <Link href="/orcamento" className="flex min-h-12 items-center rounded-xl px-3 py-2 text-ink transition hover:bg-accent-soft hover:text-accent-dark">Orçamento em PDF</Link>
                    <Link href="/quanto-cobrar" className="flex min-h-12 items-center rounded-xl px-3 py-2 text-ink transition hover:bg-accent-soft hover:text-accent-dark">Quanto cobrar</Link>
                  </nav>
                </details>
              </div>
            </div>
          </header>

          <main id="conteudo" tabIndex={-1} className="mx-auto max-w-6xl scroll-mt-32 px-4">{children}</main>

          <footer className="mt-24 border-t border-ink/10 bg-paper-deep">
            <div className="mx-auto max-w-6xl px-4 py-12">
              <div className="grid gap-8 sm:grid-cols-3">
                <div>
                  <p className="font-display text-lg font-black text-ink">
                    PEDREIROS<span className="text-accent">BR</span>
                  </p>
                  <p className="mt-2 text-sm text-ink-soft">
                    Ferramentas grátis para quem constrói e para quem reforma.
                  </p>
                </div>
                <div className="text-sm">
                  <p className="font-semibold text-ink">Ferramentas</p>
                  <ul className="mt-2 text-ink-soft [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a]:py-1">
                    <li><Link href="/calculadoras" className="hover:text-accent">Calculadoras de obra</Link></li>
                    <li><Link href="/materiais" className="hover:text-accent">Kits de materiais por serviço</Link></li>
                    <li><Link href="/orcamento" className="hover:text-accent">Gerador de orçamento PDF</Link></li>
                    <li><Link href="/quanto-cobrar" className="hover:text-accent">Quanto cobrar em 2026</Link></li>
                  </ul>
                </div>
                <div className="text-sm">
                  <p className="font-semibold text-ink">Transparência</p>
                  <p className="mt-2 text-ink-soft">
                    Simulações preliminares com fatores por estado e coeficientes de consumo.
                    Não são cotações locais nem substituem avaliação técnica. Confira preços e quantidades antes de executar.
                  </p>
                  <ul className="mt-3 text-ink-soft [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a]:py-1 [&_button]:inline-flex [&_button]:min-h-11 [&_button]:items-center [&_button]:py-1">
                    <li><Link href="/metodologia">Como calculamos as estimativas</Link></li>
                    <li><Link href="/para-pedreiros">Cadastro de profissionais</Link></li>
                    <li><Link href="/politica-de-privacidade">Privacidade</Link></li>
                    <li><Link href="/politica-de-cookies">Política de cookies</Link></li>
                    {monetizacao.bannerNecessario && <li><PreferenciasCookiesLink /></li>}
                    <li><Link href="/termos">Termos de uso</Link></li>
                    <li><Link href="/anuncie">Anuncie</Link></li>
                    <li><Link href="/contato">Contato e cancelamento</Link></li>
                  </ul>
                </div>
              </div>
              <p className="mt-10 border-t border-ink/10 pt-6 text-sm text-ink-soft">
                © {new Date().getFullYear()} {oficio.dominio} — feito no Brasil 🇧🇷
                <span className="mt-1 block">{oficio.nomePlural}BR é uma marca operada por JEAFEX Tecnologia Ltda., CNPJ 64.368.760/0001-39.</span>
              </p>
            </div>
          </footer>
        </div>
        {/* Nada abaixo carrega antes do aceite do visitante; sem anúncio nem medição ligados, nem é montado. */}
        {monetizacao.bannerNecessario && <ConsentimentoCookies medicao={monetizacao.medicao} publicidade={monetizacao.adsense.ativo} />}
        {monetizacao.medicao && <MedicaoTrafego />}
      </body>
    </html>
  );
}
