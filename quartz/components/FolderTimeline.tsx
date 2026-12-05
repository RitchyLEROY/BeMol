import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { resolveRelative } from "../util/path"
import { htmlToJsx } from "../util/jsx"
import FolderContent from "./pages/FolderContent"
import style from "./styles/folderTimeline.scss"
import path from "path"

/**
 * Lit l'année dans le frontmatter : `annee` (peut être négative, ex. -300),
 * sinon `year`, sinon l'année de `date`.
 */
function parseYear(raw: any): number | null {
  if (raw === undefined || raw === null || raw === "") return null
  if (raw instanceof Date) return raw.getFullYear()
  if (typeof raw === "number") return raw
  const m = String(raw).match(/-?\d{1,4}/)
  return m ? parseInt(m[0], 10) : null
}

/**
 * Plage : `annee_debut` + `annee_fin`, ou simplement `annee` (année unique).
 * Replis : `year`, puis `date`.
 */
type Range = { start: number; end: number | null; ongoing: boolean }

// `annee_fin: aujourd'hui` (ou today, present, présent, now, en cours)
const ONGOING = /^\s*(aujourd|today|pr[ée]sent|now|en cours)/i

function getRange(fm: any): Range | null {
  const start = parseYear(fm?.annee_debut ?? fm?.annee ?? fm?.year ?? fm?.date)
  if (start === null) return null
  const rawEnd = fm?.annee_fin
  if (typeof rawEnd === "string" && ONGOING.test(rawEnd)) {
    // année de la dernière génération du site
    return { start, end: new Date().getFullYear(), ongoing: true }
  }
  const end = parseYear(rawEnd)
  return { start, end: end !== null && end !== start ? end : null, ongoing: false }
}

function formatYear(y: number): string {
  return y < 0 ? `${Math.abs(y)} av. J.-C.` : String(y)
}

function formatRange(r: Range): string {
  if (r.ongoing) return `${formatYear(r.start)} – aujourd'hui`
  return r.end === null ? formatYear(r.start) : `${formatYear(r.start)} – ${formatYear(r.end)}`
}

export default (() => {
  // Si la page n'est pas un history.md, on garde le comportement habituel.
  const Fallback = FolderContent()

  const FolderTimeline: QuartzComponent = (props: QuartzComponentProps) => {
    const { fileData, allFiles, tree } = props
    const slug = fileData.slug as string

    if (!slug.endsWith("/history")) {
      return <Fallback {...props} />
    }

    const folder = path.dirname(slug)
    const notes = allFiles.filter((f) => {
      const s = f.slug as string
      return (
        s.startsWith(folder + "/") &&
        s !== slug &&
        !s.endsWith("/index") &&
        !s.endsWith("/history")
      )
    })

    const dated = notes
      .map((f) => ({ f, range: getRange(f.frontmatter) }))
      .filter((x): x is { f: typeof x.f; range: Range } => x.range !== null)
      .sort((a, b) => a.range.start - b.range.start || (a.range.end ?? a.range.start) - (b.range.end ?? b.range.start))
    const undated = notes.filter((f) => getRange(f.frontmatter) === null)

    return (
      <div class="popover-hint">
        <article>{htmlToJsx(fileData.filePath!, tree)}</article>

        <ol class="timeline">
          {dated.map(({ f, range }) => (
            <li class={range.end !== null ? "timeline-item timeline-range" : "timeline-item"}>
              <span class="timeline-year">{formatRange(range)}</span>
              <div class="timeline-card">
                <a href={resolveRelative(slug as any, f.slug as any)} class="internal">
                  {f.frontmatter?.title}
                </a>
                {f.description && <p>{f.description}</p>}
              </div>
            </li>
          ))}
        </ol>

        {undated.length > 0 && (
          <div class="timeline-undated">
            <h3>Sans date</h3>
            <ul>
              {undated.map((f) => (
                <li>
                  <a href={resolveRelative(slug as any, f.slug as any)} class="internal">
                    {f.frontmatter?.title}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    )
  }

  FolderTimeline.css = style
  return FolderTimeline
}) satisfies QuartzComponentConstructor
