import type { ReactElement } from "react";

// Layout comum das imagens de compartilhamento (Open Graph), 1200×630, sem fonte externa — usa a
// fonte padrão do next/og. Satori exige display:flex em qualquer div com mais de um filho (fase 14, F03).
export const OG_SIZE = { width: 1200, height: 630 };
export const OG_CONTENT_TYPE = "image/png";

export function ogLayout(opts: { eyebrow?: string; linhas: string[]; destaque?: string; subtitulo?: string }): ReactElement {
  const { eyebrow, linhas, destaque, subtitulo } = opts;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        background: "#FAF6EF",
        color: "#1C1917",
        padding: "80px",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", fontSize: 40, fontWeight: 800, letterSpacing: -1 }}>
        PEDREIROS<span style={{ color: "#C2410C" }}>BR</span>
      </div>
      {eyebrow ? (
        <div style={{ marginTop: 20, fontSize: 30, fontWeight: 700, color: "#9A3412", textTransform: "uppercase", letterSpacing: 2 }}>
          {eyebrow}
        </div>
      ) : null}
      <div style={{ marginTop: 20, display: "flex", flexDirection: "column", fontSize: 76, fontWeight: 800, lineHeight: 1.05 }}>
        {linhas.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
        {destaque ? <div style={{ color: "#C2410C" }}>{destaque}</div> : null}
      </div>
      {subtitulo ? (
        <div style={{ marginTop: 28, fontSize: 34, color: "#57534E" }}>{subtitulo}</div>
      ) : null}
    </div>
  );
}
