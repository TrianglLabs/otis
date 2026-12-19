import {
  Brain,
  Check,
  ChevronLeft,
  CircleMinus,
  CirclePlus,
  CornerDownLeft,
  Cpu,
  Download,
  Eye,
  Heart,
  Info,
  Loader2,
  Search,
  Star,
  Text,
  Trash2,
} from "lucide-react"
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { localThinkingCapability } from "../../../../inference/local-thinking.js"
import { localModelCard } from "../../../../inference/model-cards.js"
import type {
  HostedPickerChoice,
  LocalPickerChoice,
  ModelPickerChoice,
  ModelPickerItem,
} from "../../../../inference/picker-catalog.js"
import {
  arrangeFavorites,
  filterModelPickerItems,
  modelVendor,
  pickerItemKey,
} from "../../../../inference/picker-filter.js"
import {
  HOSTED_PROVIDER_INFO,
  isHostedProvider,
  type ModelScores,
  scoreKey,
} from "../../../../inference/types.js"
import { Button, IconButton } from "../../components/Button.js"
import { Icon, VendorMark } from "../../components/Icon.js"
import { CubeLoader } from "../../components/OtisMark.js"
import { ProgressStop } from "../../components/Progress.js"
import { formatContextWindow, formatMemory, formatUsd } from "../../format.js"
import { useI18n } from "../../i18n/index.js"
import { useDesktop, useDesktopState, useScrollbarFlash } from "../../runtime.js"
import {
  isPickerRowSelectable,
  localModelFacts,
  mergeModelLoad,
  pickerDetailParts,
} from "./model-list.js"

/**
 * The model catalog overlay, opened from the composer's model chip. The catalog loads on open and
 * reloads when an in-flight load settles (download flags move); progress and failures stream in
 * through status events and are overlaid onto the fetched rows. A search box at the top narrows
 * the rows by name, id, or provider. Selection resolves through the main process, which
 * owns the model host. Downloaded managed-local models carry a delete affordance: hover the row,
 * confirm, and the main process removes the cached GGUFs — stopping the server and clearing the
 * selection first when that model is the active one. A hosted or curated managed-local row carries
 * an info affordance that pushes the model's card over the list (see ModelCard). A heart favorites
 * any row, listing it under Favorites on top with its provider named.
 */
export function ModelPicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { api } = useDesktop()
  const { t } = useI18n()
  const state = useDesktopState("modelLoad", "favoriteModels")
  const [items, setItems] = useState<ModelPickerItem[]>()
  const [scores, setScores] = useState<ModelScores>()
  const [query, setQuery] = useState("")
  const [listError, setListError] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [confirmingDeleteKey, setConfirmingDeleteKey] = useState<string>()
  // The row being deleted, while the main process removes the GGUFs: the row shows progress and
  // every conflicting control (select, other deletes) stays disabled until it settles.
  const [deletingKey, setDeletingKey] = useState<string>()
  // The model whose card is pushed over the list.
  const [detailKey, setDetailKey] = useState<string>()
  const modelLoad = state?.modelLoad ?? null
  const favorites = new Set(state?.favoriteModels)
  const scrollbar = useScrollbarFlash()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // The catalog and its scores. Loads overlap, as one at mount and one at an early open, and may
  // answer out of order, so only the latest one's answers apply. An answer the same as the last
  // keeps the state as it was, so no row renders again for nothing.
  const latestLoad = useRef(0)
  const load = useCallback(async () => {
    const id = ++latestLoad.current
    // Optional: without them, or an OpenRouter key, the cards go without scores.
    void api.listModelScores().then(
      (next) => {
        if (id === latestLoad.current) setScores((last) => sameOr(last, next))
      },
      () => {},
    )
    try {
      const next = await api.listModels()
      if (id !== latestLoad.current) return
      setItems((last) => sameOr(last, next))
      setListError(undefined)
    } catch (error) {
      if (id === latestLoad.current)
        setListError(error instanceof Error ? error.message : String(error))
    }
  }, [api])

  // Loaded once at mount, so the first open already shows the catalog on the active model.
  useEffect(() => {
    void load()
  }, [load])

  // Hidden, not unmounted, while closed (see AppShell); the rows stay too, since hovered ones
  // carry transitions. Each open reloads the catalog behind a cleared search.
  useEffect(() => {
    if (open) {
      void load()
      inputRef.current?.focus()
      return
    }
    setQuery("")
    setActionError(undefined)
    setConfirmingDeleteKey(undefined)
    setDetailKey(undefined)
  }, [open, load])

  // The list opens on the active model, as a menu opens on its checked item: once on the rows
  // kept from the last open, and again when the fresh catalog lands. Its section's heading leads
  // when both fit, so no row sits cut under the search field; else the row is centred. Before
  // paint, so no frame shows the top first.
  useLayoutEffect(() => {
    const list = listRef.current
    const active = list?.querySelector<HTMLElement>(".modelPicker-row.active")
    if (!open || !list || !active) return
    let heading = active.previousElementSibling
    while (heading && !heading.classList.contains("popover-section"))
      heading = heading.previousElementSibling
    // Layout offsets, which the popover's opening scale does not distort.
    const top = (element: Element) => (element as HTMLElement).offsetTop - list.offsetTop
    const bottom = top(active) + active.offsetHeight
    list.scrollTop =
      heading && bottom - top(heading) <= list.clientHeight
        ? top(heading) - 6
        : top(active) - (list.clientHeight - active.offsetHeight) / 2
  }, [open, items])

  // A finished load changes downloaded flags and availability labels; refresh the catalog once it
  // settles.
  const loadWasInFlight = useRef(false)
  useEffect(() => {
    if (modelLoad) {
      loadWasInFlight.current = true
      return
    }
    if (!loadWasInFlight.current) return
    loadWasInFlight.current = false
    if (open) void load()
  }, [modelLoad, load, open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.stopPropagation()
      // A pushed card absorbs the first Escape, then a pending delete confirmation, then a search
      // query; the next one closes the catalog.
      if (detailKey !== undefined) setDetailKey(undefined)
      else if (confirmingDeleteKey !== undefined) setConfirmingDeleteKey(undefined)
      else if (query) setQuery("")
      else onClose()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [open, onClose, detailKey, confirmingDeleteKey, query])

  const rows = filterModelPickerItems(
    arrangeFavorites(mergeModelLoad(items ?? [], modelLoad), favorites),
    query,
  )
  const noMatches =
    items !== undefined && query.trim() !== "" && !rows.some((r) => r.kind === "model")
  const detail = rows.find(
    (row): row is LocalPickerChoice | HostedPickerChoice =>
      row.kind === "model" && hasModelCard(row) && pickerItemKey(row) === detailKey,
  )
  const select = async (key: string) => {
    setActionError(undefined)
    const result = await api.selectModel(key)
    if (result.ok) return onClose()
    // Cancellation and supersession simply return the row to normal.
    if (
      result.reason !== "The selection was cancelled." &&
      result.reason !== "The selection was superseded."
    ) {
      setActionError(result.reason)
    }
  }

  return (
    <>
      <button
        type="button"
        className="overlayBackdrop"
        aria-label={t("models.close")}
        onClick={onClose}
        hidden={!open}
      />
      <div
        className="popover modelPicker noDrag"
        role="dialog"
        aria-modal="true"
        aria-label={t("models.select")}
        hidden={!open}
      >
        {detail ? (
          <ModelCard
            item={detail}
            score={scoreOf(scores, detail)}
            error={actionError}
            busy={modelLoad?.status.kind === "progress"}
            onBack={() => setDetailKey(undefined)}
            onSelect={() => void select(pickerItemKey(detail))}
          />
        ) : null}
        <div className="modelPicker-catalog" hidden={detail !== undefined}>
          <div className="popover-search">
            <Icon icon={Search} size={14} />
            <input
              ref={inputRef}
              type="text"
              placeholder={t("models.searchPlaceholder")}
              aria-label={t("models.searchPlaceholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
          </div>
          {noMatches ? <div className="modelPicker-message">{t("models.noMatches")}</div> : null}
          {listError ? (
            <div className="modelPicker-message modelPicker-error">{listError}</div>
          ) : null}
          {actionError ? (
            <div className="modelPicker-message modelPicker-error">{actionError}</div>
          ) : null}
          {!items && !listError ? <CubeLoader label={t("common.loadingModels")} /> : null}
          {/* The thumb appears on hover and flashes while scrolling, like the transcript. */}
          <div
            ref={listRef}
            className={`modelPicker-list${scrollbar.scrolling ? " scrolling" : ""}`}
            onScroll={scrollbar.onScroll}
          >
            {rows.map((item) => {
              if (item.kind === "header") {
                return (
                  <div key={item.id} className="popover-section">
                    {/* Hosted sections carry the provider's brand name, which is not translated. */}
                    {item.id === "header-favorites"
                      ? t("models.favorites")
                      : item.id === "header-pair"
                        ? t("models.serverHeading")
                        : item.id === "header-local"
                          ? t("models.local")
                          : item.displayName}
                  </div>
                )
              }
              const key = pickerItemKey(item)
              const favorite = favorites.has(key)
              const selectable = isPickerRowSelectable(item)
              const status = "status" in item ? item.status : undefined
              const loading = status?.kind === "progress"
              const detailClass = `modelPicker-detail${status?.kind === "error" ? " error" : ""}`
              // A managed-local model with files on this machine, or one the user added, which
              // deleting also removes from the list.
              const deletable =
                item.provider === "local" &&
                "hasDownloadedPacking" in item &&
                (item.hasDownloadedPacking || item.added) &&
                !loading
              return (
                <div key={key} className={`modelPicker-row${item.active ? " active" : ""}`}>
                  {deletingKey === key ? (
                    <div className="modelPicker-confirm">
                      <span className="modelPicker-confirmText">
                        {t("models.deletingName", { name: item.displayName })}
                      </span>
                      <span className="modelPicker-spinner">
                        <Icon icon={Loader2} size={12} />
                      </span>
                    </div>
                  ) : confirmingDeleteKey === key ? (
                    <div className="modelPicker-confirm">
                      <span className="modelPicker-confirmText">
                        {t("models.deleteNameConfirm", { name: item.displayName })}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirmingDeleteKey(undefined)}
                      >
                        {t("palette.keep")}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={async () => {
                          setConfirmingDeleteKey(undefined)
                          setActionError(undefined)
                          setDeletingKey(key)
                          try {
                            const result = await api.deleteLocalModel(item.id)
                            if (result.ok) void load()
                            else setActionError(result.reason)
                          } catch (error) {
                            setActionError(error instanceof Error ? error.message : String(error))
                          } finally {
                            setDeletingKey(undefined)
                          }
                        }}
                      >
                        {t("palette.delete")}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="modelPicker-select"
                        aria-current={item.active || undefined}
                        disabled={!selectable || loading || deletingKey !== undefined}
                        onClick={() => void select(key)}
                      >
                        <VendorMark vendor={modelVendor(item)} label={item.displayName} />
                        <span className="modelPicker-rowText">
                          <span className="modelPicker-name">
                            <span>{item.displayName}</span>
                            {"recommended" in item && item.recommended ? (
                              <span
                                className="modelPicker-recommended"
                                title={t("common.recommended")}
                              >
                                <Icon icon={Star} size={11} />
                              </span>
                            ) : null}
                            {"cpuOffload" in item && item.cpuOffload ? (
                              <span
                                className="modelPicker-cpuOffload"
                                title={t("models.partlyOnCpu")}
                              >
                                <Icon icon={Cpu} size={11} />
                              </span>
                            ) : null}
                            {item.active ? (
                              <Icon icon={Check} size={13} className="modelPicker-check" />
                            ) : null}
                          </span>
                          <span className={detailClass}>
                            {status?.label ?? (
                              <ModelDetail
                                item={item}
                                favorite={favorite}
                                intelligence={scoreOf(scores, item)?.intelligence}
                              />
                            )}
                          </span>
                        </span>
                      </button>
                      {/* The active row is the highlighted one; its rail holds the info and trash
                        affordances, shown on hover. Cancel and download have their own
                        slots only while they apply. */}
                      {hasModelCard(item) ? (
                        <IconButton
                          icon={Info}
                          label={t("models.cardAbout", { name: item.displayName })}
                          size={22}
                          className="modelPicker-info"
                          onClick={() => setDetailKey(key)}
                        />
                      ) : null}
                      {deletable ? (
                        <IconButton
                          icon={Trash2}
                          label={t("models.deleteName", { name: item.displayName })}
                          size={22}
                          className="modelPicker-delete"
                          disabled={deletingKey !== undefined}
                          onClick={() => {
                            setActionError(undefined)
                            setConfirmingDeleteKey(key)
                          }}
                        />
                      ) : null}
                      {/* The stop control carries the download's progress as its ring. */}
                      {loading ? (
                        <ProgressStop
                          percent={status.percent}
                          label={t("common.cancelModelLoad")}
                          className="modelPicker-cancel"
                          onClick={() => void api.cancelModelSelection()}
                        />
                      ) : null}
                      {/* The heart sits beside download and takes no room until hovered or filled. */}
                      <IconButton
                        icon={Heart}
                        label={t(favorite ? "models.unfavoriteName" : "models.favoriteName", {
                          name: item.displayName,
                        })}
                        size={22}
                        className={`modelPicker-favorite${favorite ? " on" : ""}`}
                        aria-pressed={favorite}
                        onClick={() =>
                          api
                            .setModelFavorite(key, !favorite)
                            .catch((error) =>
                              setActionError(
                                error instanceof Error ? error.message : String(error),
                              ),
                            )
                        }
                      />
                      {"downloaded" in item &&
                      !item.downloaded &&
                      selectable &&
                      modelLoad?.status.kind !== "progress" ? (
                        <IconButton
                          icon={Download}
                          label={t("models.downloadName", { name: item.displayName })}
                          size={22}
                          className="modelPicker-download"
                          disabled={deletingKey !== undefined}
                          onClick={() => void select(key)}
                        />
                      ) : null}
                    </>
                  )}
                </div>
              )
            })}
          </div>
          <div className="popover-footer">
            <Icon icon={CornerDownLeft} size={11} /> {t("popover.footer")}
          </div>
        </div>
      </div>
    </>
  )
}

/**
 * A model's card over the page it was opened from, which stays as it was behind it. The backdrop,
 * Escape, or the card's back link closes it. It renders into the body, above Settings.
 */
export function ModelCardDialog({
  item,
  score,
  onClose,
}: {
  item: LocalPickerChoice | HostedPickerChoice
  score?: ModelScores[string] & { front?: boolean }
  onClose: () => void
}) {
  const { t } = useI18n()
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => dialog.current?.focus(), [])
  return createPortal(
    <>
      <button
        type="button"
        className="overlayBackdrop"
        aria-label={t("models.cardBack")}
        onClick={onClose}
      />
      <div
        ref={dialog}
        className="popover modelCardDialog noDrag"
        role="dialog"
        aria-modal="true"
        aria-label={item.displayName}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose()
        }}
      >
        <ModelCard item={item} score={score} onBack={onClose} />
      </div>
    </>,
    document.body,
  )
}

/**
 * A row's detail line — context, modality with its icon, and a hosted model's Intelligence Index
 * where OpenRouter scores it — shared with Settings.
 */
export function ModelDetail({
  item,
  favorite,
  intelligence,
}: {
  item: ModelPickerChoice
  favorite?: boolean
  intelligence?: number
}) {
  const { t } = useI18n()
  return (
    <>
      {pickerDetailParts(item, t, favorite).map((part, index) => (
        <Fragment key={`${part.label}-${index}`}>
          {index > 0 ? <span aria-hidden>·</span> : null}
          <span
            className={
              part.modality
                ? `modelPicker-modality modelPicker-modality-${part.modality}`
                : undefined
            }
          >
            {part.modality ? (
              <Icon icon={part.modality === "vision" ? Eye : Text} size={11} />
            ) : null}
            {part.label}
          </span>
        </Fragment>
      ))}
      {intelligence !== undefined ? (
        <>
          <span aria-hidden>·</span>
          <span
            className="modelPicker-intelligence"
            data-tip={`${t("models.factIntelligenceTerm")} · ${t("models.factIntelligenceHint")}`}
          >
            <Icon icon={Brain} size={11} />
            {intelligence}
          </span>
        </>
      ) : null}
    </>
  )
}

/** The last value when the next has the same content, which React then keeps as rendered. */
function sameOr<T>(last: T | undefined, next: T): T {
  return last !== undefined && JSON.stringify(last) === JSON.stringify(next) ? last : next
}

/**
 * A hosted model's benchmark scores. Not a local model's: its weights may share a name with a
 * hosted one, but run compressed.
 */
export function scoreOf(scores: ModelScores | undefined, item: ModelPickerChoice) {
  return isHostedProvider(item.provider) ? scores?.[scoreKey(item.id)] : undefined
}

/** A model with a card: any hosted model, from its provider's list, or a curated local one. */
export function hasModelCard(
  item: ModelPickerChoice,
): item is LocalPickerChoice | HostedPickerChoice {
  return item.provider === "local" ? !!localModelCard(item.id) : isHostedProvider(item.provider)
}

/**
 * A model's card, pushed over a model list. A managed-local model's curated copy comes from the
 * author's model card and its figures from the picker's fit for this machine; a hosted model's
 * description and figures come from its provider's list. The button beside the name selects the
 * model, downloading a local one first when it is not cached; a list that only shows models
 * passes no `onSelect` and gets no button.
 */
export function ModelCard({
  item,
  score,
  error,
  busy,
  onBack,
  onSelect,
}: {
  item: LocalPickerChoice | HostedPickerChoice
  /** A hosted model's benchmark scores, and whether it is on the Pareto front shown beside it. */
  score?: ModelScores[string] & { front?: boolean }
  error?: string
  busy?: boolean
  onBack: () => void
  onSelect?: () => void
}) {
  const { t, locale } = useI18n()
  const vendor = modelVendor(item)
  const card = item.provider === "local" ? localModelCard(item.id) : undefined
  const provider = item.provider === "local" ? "" : HOSTED_PROVIDER_INFO[item.provider].name
  const summary = card?.summary ?? (item.provider === "local" ? undefined : item.description)
  // A figure's hint shows on hover; its caption, under the figure.
  let stats: { term: string; value: string; hint?: string; caption?: string; cpu?: boolean }[]
  if (item.provider === "local") {
    const thinking = localThinkingCapability(item.id)
    const facts = localModelFacts(item, t, locale)
    const fact = (term: string) => facts.find((entry) => entry.term === term)
    const quality = fact(t("models.factQualityTerm"))
    const bits = Number(item.quant?.match(/\d+/)?.[0])
    const last = thinking?.levels[thinking.levels.length - 1]
    // An estimate until the model loads, marked as the row marks it with "Est.".
    const context = formatContextWindow(item.contextLength).replace(/^~/, "")
    stats = [
      {
        term: t("models.factContextTerm"),
        value: item.loadedContextLength === undefined ? `~${context}` : context,
        hint: fact(t("models.factContextTerm"))?.hint,
      },
      ...(item.memoryBytes !== undefined
        ? [
            {
              term: t("models.factMemoryTerm"),
              value: formatMemory(item.memoryBytes),
              hint: item.cpuOffload ? t("models.partlyOnCpu") : undefined,
              cpu: item.cpuOffload,
            },
          ]
        : []),
      ...(quality
        ? [
            {
              term: quality.term,
              value: bits >= 16 ? quality.value : t("models.cardBits", { bits }),
              hint: `${quality.value} · ${quality.hint}`,
            },
          ]
        : []),
      {
        term: t("models.factInputTerm"),
        value: t(item.supportsImageInput ? "models.vision" : "models.text"),
      },
      {
        term: t("thinking.label"),
        value:
          thinking && last
            ? `${t(`thinking.${thinking.levels[0]}`)} – ${t(`thinking.${last}`)}`
            : t("models.cardThinkingNone"),
        hint: thinking
          ? t("models.cardThinking", {
              levels: thinking.levels.map((level) => t(`thinking.${level}`)).join(", "),
              level: t(`thinking.${thinking.defaultLevel}`),
            })
          : undefined,
      },
    ]
  } else {
    const { price } = item
    stats = [
      ...(item.contextLength
        ? [{ term: t("models.factContextTerm"), value: formatContextWindow(item.contextLength) }]
        : []),
      // A reply limit reads as a round figure; its exact count is not what matters.
      ...(item.maxOutputTokens
        ? [
            {
              term: t("models.factOutputTerm"),
              value: formatContextWindow(item.maxOutputTokens).replace(/^~/, ""),
            },
          ]
        : []),
      {
        term: t("models.factInputTerm"),
        value: t(item.supportsImageInput ? "models.vision" : "models.text"),
      },
      ...(item.reasoning === undefined
        ? []
        : [
            {
              term: t("thinking.label"),
              value: t(item.reasoning ? "models.cardThinkingOn" : "models.cardThinkingOff"),
            },
          ]),
      ...(price
        ? [
            {
              term: t("models.factPriceTerm"),
              value:
                price.input === 0 && price.output === 0
                  ? t("models.cardFree")
                  : `${formatUsd(price.input, locale)} / ${formatUsd(price.output, locale)}`,
              caption: t("models.factPriceHint"),
            },
          ]
        : []),
    ]
  }
  // A hosted model's scores, each with where it comes from, in tiles of their own.
  const scoreStats = [
    ...(score?.intelligence !== undefined
      ? [
          {
            term: t("models.factIntelligenceTerm"),
            value: String(score.intelligence),
            hint: t("models.factIntelligenceHint"),
          },
        ]
      : []),
    ...(score?.gpqa
      ? [
          {
            term: t("models.factGpqaTerm"),
            value: `${Math.round(score.gpqa.accuracy * 100)}%`,
            hint: t("models.factGpqaHint", { cost: formatUsd(score.gpqa.costPerTask, locale) }),
          },
        ]
      : []),
  ]
  // A hosted model's maker, whose servers run it, and when it came out.
  const released =
    item.provider === "local" || !item.releasedAt
      ? undefined
      : new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" }).format(
          item.releasedAt * 1000,
        )
  return (
    <article className="modelCard" aria-label={item.displayName}>
      <div className="modelCard-bar">
        <button type="button" className="backLink" onClick={onBack}>
          <Icon icon={ChevronLeft} size={13} />
          {t("models.cardBack")}
        </button>
      </div>
      <div className="modelCard-scroll">
        <header className="modelCard-hero">
          <div className="modelCard-headline">
            <VendorMark vendor={vendor} label={item.displayName} className="modelCard-mark" />
            <div className="modelCard-naming">
              <h2 className="modelCard-title">
                {item.displayName}
                {"recommended" in item && item.recommended ? (
                  <span className="modelPicker-recommended" title={t("common.recommended")}>
                    <Icon icon={Star} size={14} />
                  </span>
                ) : null}
              </h2>
              <div className="modelCard-author">
                {card?.author ?? [vendor?.name, provider, released].filter(Boolean).join(" · ")}
                {score?.front ? (
                  <span className="accentBadge" data-tip={t("settings.paretoNote")}>
                    {t("models.paretoFront")}
                  </span>
                ) : null}
              </div>
            </div>
            {!item.available || item.active ? (
              <span className="modelCard-state">
                {item.active ? t("models.cardActive") : item.availabilityLabel}
              </span>
            ) : onSelect ? (
              <Button variant="primary" size="sm" disabled={busy} onClick={onSelect}>
                {item.provider !== "local" || item.downloaded ? null : (
                  <Icon icon={Download} size={12} />
                )}
                {t(
                  item.provider !== "local" || item.downloaded
                    ? "models.cardUse"
                    : "models.cardDownloadUse",
                )}
              </Button>
            ) : null}
          </div>
          {error ? <p className="modelCard-error">{error}</p> : null}
          {summary ? <p className="modelCard-summary">{summary}</p> : null}
        </header>
        {scoreStats.length ? (
          <dl className="modelCard-scores">
            {scoreStats.map((stat) => (
              <div key={stat.term} className="modelCard-score">
                <dd>{stat.value}</dd>
                <dt>{stat.term}</dt>
                <span>{stat.hint}</span>
              </div>
            ))}
          </dl>
        ) : null}
        <dl className="modelCard-metrics">
          {stats.map((stat) => (
            <div key={stat.term} className="modelCard-metric" data-tip={stat.hint}>
              <dt>{stat.term}</dt>
              <dd>
                {stat.value}
                {stat.cpu ? (
                  <span className="modelPicker-cpuOffload">
                    <Icon icon={Cpu} size={11} />
                  </span>
                ) : null}
              </dd>
              {stat.caption ? <span className="modelCard-caption">{stat.caption}</span> : null}
            </div>
          ))}
        </dl>
        {(card
          ? ([
              ["best", t("models.cardBestAt"), card.bestAt, CirclePlus],
              ["worst", t("models.cardWorstAt"), card.worstAt, CircleMinus],
            ] as const)
          : []
        ).map(([tone, heading, claims, glyph]) => (
          <section key={tone} className="modelCard-section">
            <h3 className="modelCard-heading">{heading}</h3>
            <ul className="modelCard-group">
              {claims.map((claim) => (
                <li key={claim}>
                  <span className={`modelCard-glyph ${tone}`}>
                    <Icon icon={glyph} size={15} />
                  </span>
                  {claim}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {card ? (
          <p className="modelCard-source">
            {t("models.cardSourceNote")}{" "}
            <a href={card.source} target="_blank" rel="noreferrer">
              {t("models.cardSource")}
            </a>
          </p>
        ) : (
          <p className="modelCard-source">{t("models.cardHostedSource", { provider })}</p>
        )}
      </div>
    </article>
  )
}
