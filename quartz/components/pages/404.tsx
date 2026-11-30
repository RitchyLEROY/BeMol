import { i18n } from "../../i18n"
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "../types"

const NotFound: QuartzComponent = ({ cfg, ctx }: QuartzComponentProps) => {
  const url = new URL(`https://${cfg.baseUrl ?? "example.com"}`)
  const baseDir = ctx.argv.serve ? "/" : url.pathname

  return (
    <article class="popover-hint">
      <h1>Page en construction</h1>
      <p>Cette page n'existe pas encore, elle arrive bientôt.</p>
      <div
        id="mol"
        data-file="caffeine.sdf"
        style="width:300px;height:300px;position:relative;margin:1rem auto;"
      ></div>
      <a href={baseDir}>{i18n(cfg.locale).pages.error.home}</a>
      <script
        dangerouslySetInnerHTML={{
          __html: `
          if (typeof fetchData !== "undefined") {
            fetchData.then(function(index) {
              var basePath = document.body.dataset.basepath || "";
              if (basePath.length > 1 && basePath.endsWith("/")) {
                basePath = basePath.slice(0, -1);
              }
              var pathname = window.location.pathname;
              var hasBasePrefix = basePath.length > 1 && pathname.startsWith(basePath);
              if (hasBasePrefix) {
                pathname = pathname.slice(basePath.length);
              }
              if (pathname.startsWith("/")) {
                pathname = pathname.slice(1);
              }
              if (pathname.endsWith("/")) {
                pathname = pathname.slice(0, -1);
              }
              if (pathname.endsWith(".html")) {
                pathname = pathname.slice(0, -5);
              }
              if (pathname.endsWith("/index")) {
                pathname = pathname.slice(0, -6);
              }
              var lowered = pathname.toLowerCase();
              if (lowered !== pathname && index[lowered] != null) {
                var prefix = hasBasePrefix ? basePath : "";
                var target = prefix + (prefix.endsWith("/") ? "" : "/") + lowered;
                window.location.replace(target);
              }
            });
          }
          `,
        }}
      />
    </article>
  )
}

// Molécule 3D qui tourne (3Dmol.js). Ce script est inclus sur toutes les pages
// par Quartz : on ne fait donc rien si l'élément #mol n'existe pas.
NotFound.afterDOMLoaded = `
function initMolecule() {
  var el = document.getElementById("mol")
  if (!el || el.dataset.ready) return
  el.dataset.ready = "1"

  function draw() {
    var base = (document.body.dataset.basepath || "/").replace(/\\/+$/, "") + "/"
    var file = el.dataset.file
    fetch(base + "static/molecules/" + file)
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status)
        return r.text()
      })
      .then(function (text) {
        var v = $3Dmol.createViewer(el, { backgroundAlpha: 0 })
        v.addModel(text, "sdf")
        v.setStyle({}, { stick: {}, sphere: { scale: 0.25 } })
        v.zoomTo()
        v.render()
        v.spin("y", 0.5)
      })
      .catch(function (e) {
        console.error("Molécule non chargée :", e)
      })
  }

  if (window.$3Dmol) {
    draw()
  } else {
    var s = document.createElement("script")
    s.src = "https://3Dmol.org/build/3Dmol-min.js"
    s.onload = draw
    document.head.appendChild(s)
  }
}

initMolecule()
document.addEventListener("nav", initMolecule)
`

export default (() => NotFound) satisfies QuartzComponentConstructor
