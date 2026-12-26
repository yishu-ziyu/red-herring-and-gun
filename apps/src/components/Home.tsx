/** 首页：贴进来，开始查。下面是真查过的例子，点开就能看，不用等。 */
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ImagePlus, X } from "lucide-react";
import { loadQuota, loadSamples, startCheck, type Quota, type Sample } from "@/lib/api";
import { dayOf, messageOf, TONE_TEXT, verdictOf } from "@/lib/present";
import { hrefOf, navigate } from "@/lib/route";
import { cancelEdit, submitDraft, updateDraft, useDraft } from "@/lib/draft";
import { MAX_IMAGES } from "@shared/limits";
import { Button, cx, Problem } from "./ui";

/** 服务器一次收 10MB；图片转成文本会变大三分之一。 */
const MAX_BYTES = 7 * 1024 * 1024;

const MOUSE = window.matchMedia("(pointer: fine)").matches;

const toDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error("这张图读不了，换一张试试"));
  reader.readAsDataURL(file);
});

export function Home() {
  const { text, images, editing, snapshotOnly, question, busy, error } = useDraft();
  const [previews, setPreviews] = useState<string[]>([]);
  const setError = (error: string) => updateDraft({ error });
  const [quota, setQuota] = useState<Quota | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { loadQuota().then(setQuota, () => {}); }, []);
  useEffect(() => {
    const urls = images.map((file) => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [images]);

  useEffect(() => {
    if (editing && box.current) {
      box.current.focus();
      box.current.setSelectionRange(box.current.value.length, box.current.value.length);
    }
  }, [editing]);

  const add = (files: FileList | null | undefined) => {
    const pictures = [...(files ?? [])].filter((file) => file.type.startsWith("image/"));
    if (!pictures.length) return false;
    const next = [...images, ...pictures];
    updateDraft({ images: next.slice(0, MAX_IMAGES), error: next.length > MAX_IMAGES ? `一次最多 ${MAX_IMAGES} 张图，多出来的没有加上` : "" });
    return true;
  };

  const usedUp = quota?.enforced === true && quota.remaining <= 0;
  const start = async () => {
    if (busy || usedUp) return;
    if (!text.trim() && !images.length) {
      box.current?.focus();
      return setError(MOUSE ? "先把要查的话贴进框里，截图也行" : "先长按上面的框，把要查的话贴进来");
    }
    if (images.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES) return setError("图片加起来超过 7MB 了，去掉一张或截小一点");
    const id = await submitDraft(async (input, fresh) => startCheck(input.text, await Promise.all(input.images.map(toDataUrl)), fresh));
    if (id && box.current) navigate({ view: "check", id });
  };

  return (
    <main className="mx-auto w-full max-w-[752px] px-4 pt-10 pb-20 sm:pt-16">
      <h1 className="text-[clamp(1.9rem,5vw,2.55rem)] leading-tight font-bold tracking-tight">这段话能信吗<span className="text-brand">？</span></h1>
      <p className="mt-3 text-base text-soft">贴一段消息、链接或截图，逐条核对说法，找到原文出处。</p>

      <form
        className="surface-composer corner-smooth mt-6 rounded-[20px] p-3 sm:p-3.5"
        onSubmit={(event) => { event.preventDefault(); void start(); }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => { event.preventDefault(); add(event.dataTransfer.files); }}
      >
        {editing ? (
          <div className="mb-2 flex items-center justify-between gap-2 text-sm text-soft">
            <p role="status" id="edit-hint">{question ? <strong className="block text-ink">{question}</strong> : null}{snapshotOnly ? "仅带回记录中的文字，可能是识别结果或网页标题。原图请重新添加。" : "编辑后会重新核查，原记录保留。"}</p>
            <Button look="quiet" disabled={busy} onClick={cancelEdit}>取消编辑</Button>
          </div>
        ) : null}
        <textarea
          readOnly={busy}
          ref={box}
          aria-label="要查的内容"
          aria-describedby={editing ? "edit-hint" : undefined}
          autoFocus={MOUSE}
          placeholder={MOUSE ? "粘贴到这里，截图也可以直接粘贴或拖进来" : "长按这里粘贴"}
          value={text}
          onChange={(event) => { updateDraft({ text: event.target.value }); }}
          onPaste={(event) => { if (add(event.clipboardData.files)) event.preventDefault(); }}
          onKeyDown={(event) => { if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void start(); } }}
          className="block field-sizing-content max-h-[40vh] min-h-32 w-full resize-none bg-transparent px-1 text-base outline-none placeholder:text-soft"
        />
        {previews.length ? (
          <ul className="mt-2 flex flex-wrap gap-2">
            {previews.map((url, i) => (
              <li key={url} className="relative">
                <img src={url} alt={`第 ${i + 1} 张图`} className="corner-smooth size-20 rounded-[10px] object-cover ring-1 ring-inset ring-black/10" />
                <button type="button" aria-label={`去掉第 ${i + 1} 张图`} disabled={busy} onClick={() => updateDraft({ images: images.filter((_, n) => n !== i) })} className="btn-tactile absolute -top-2 -right-2 grid size-11 place-items-center">
                  <span className="grid size-6 place-items-center rounded-full bg-ink text-white shadow-sm"><X className="size-3.5" aria-hidden /></span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <Button look="quiet" className="-ml-1 px-2.5! [&:has(>svg:first-child)]:ps-2!" onClick={() => picker.current?.click()} disabled={busy || images.length >= MAX_IMAGES}>
            <ImagePlus className="size-[18px]" aria-hidden />加截图
          </Button>
          <input ref={picker} type="file" disabled={busy} accept="image/*" multiple hidden onChange={(event) => { add(event.target.files); event.target.value = ""; }} />
          <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
            {quota?.enforced ? <span className="text-sm text-soft tabular-nums">{usedUp ? "今天的次数用完了，明天再来" : `今天还能查 ${quota.remaining} 次`}</span> : null}
            <Button type="submit" look="primary" className="min-w-[6.25rem] px-6" disabled={busy || usedUp} data-start>{busy ? "正在提交" : editing ? "重新核查" : "查一下"}</Button>
          </div>
        </div>
      </form>
      {error ? <div className="mt-3"><Problem>{error}</Problem></div> : null}
      <Samples />
    </main>
  );
}

function Samples() {
  const [samples, setSamples] = useState<Sample[]>([]);
  useEffect(() => { void loadSamples().then(setSamples); }, []);
  if (!samples.length) return null;
  return (
    <section className="mt-12">
      <h2 className="flex items-center gap-2 text-base font-semibold"><span aria-hidden className="h-4 w-1 bg-brand" />核查选读</h2>
      <ul className="mt-3 border-b border-line">
        {samples.map(({ id, snapshot }) => {
          const verdict = verdictOf(snapshot);
          return verdict ? (
            <li key={id} className="border-t border-line">
              <a
                href={hrefOf({ view: "sample", id })}
                onClick={(event) => { if (!event.metaKey && !event.ctrlKey) { event.preventDefault(); navigate({ view: "sample", id }); } }}
                className="group grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1.5 py-5"
              >
                <span className="col-span-full flex flex-wrap items-center gap-x-3 text-sm">
                  <span className={cx("font-semibold", TONE_TEXT[verdict.tone])}>{verdict.headline}</span>
                  <span className="text-soft tabular-nums">{dayOf(snapshot.checkedAt)}</span>
                </span>
                <span className="line-clamp-2 text-base font-semibold transition-colors duration-150 group-hover:text-brand sm:text-[18px]">{messageOf(snapshot.originalClaim)}</span>
                <ArrowUpRight className="arrow-nudge mt-1 size-4 text-soft group-hover:text-brand" aria-hidden />
                <span className="col-span-full text-sm text-soft">{verdict.danger ? `${verdict.danger}。` : ""}{verdict.answer}</span>
              </a>
            </li>
          ) : null;
        })}
      </ul>
    </section>
  );
}
