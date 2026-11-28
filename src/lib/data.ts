import { dataUrl } from "./utils";
import type { DataIndex, Filters, Option, Question } from "./types";

export type BankSnapshot = {
  sources: DataIndex["sources"];
  updatedAt: string | null;
  questionCount: number | null;
  questions: Question[];
  warnings: string[];
  loadedFiles: number;
  totalFiles: number;
  done: boolean;
};

const LOAD_CONCURRENCY = 6;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function parseQuestion(raw: unknown): Question | null {
  if (
    !isRecord(raw) ||
    typeof raw.id !== "string" ||
    typeof raw.source !== "string" ||
    typeof raw.type !== "string" ||
    typeof raw.question !== "string"
  ) {
    return null;
  }
  const options: Option[] = Array.isArray(raw.options)
    ? raw.options.flatMap((item) => {
        if (!isRecord(item) || typeof item.id !== "string") return [];
        return [
          {
            id: item.id,
            text: typeof item.text === "string" ? item.text : "",
            image: typeof item.image === "string" ? item.image : null,
          },
        ];
      })
    : [];
  return {
    id: raw.id,
    source: raw.source,
    category: typeof raw.category === "string" ? raw.category : "rules",
    licenceCodes: Array.isArray(raw.licenceCodes)
      ? raw.licenceCodes.filter((code): code is string => typeof code === "string")
      : [],
    type: raw.type,
    question: raw.question,
    image: typeof raw.image === "string" ? raw.image : null,
    options,
    answer: raw.answer,
    explanation: typeof raw.explanation === "string" ? raw.explanation : undefined,
    tags: Array.isArray(raw.tags)
      ? raw.tags.filter((tag): tag is string => typeof tag === "string")
      : [],
    sourceRef: typeof raw.sourceRef === "string" ? raw.sourceRef : null,
    manualRef: typeof raw.manualRef === "string" ? raw.manualRef : null,
  };
}

function dataFiles(index: DataIndex): string[] {
  if (Array.isArray(index.packs) && index.packs.length > 0) return index.packs;
  return index.batches;
}

async function readPayload(
  rel: string,
  signal?: AbortSignal,
): Promise<{ questions?: unknown[] }> {
  const url = dataUrl(rel);
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Could not load ${url} (${response.status})`);
  }
  return (await response.json()) as { questions?: unknown[] };
}

function appendQuestions(
  payload: { questions?: unknown[] },
  rel: string,
  seen: Set<string>,
  questions: Question[],
  warnings: string[],
) {
  for (const raw of payload.questions ?? []) {
    const question = parseQuestion(raw);
    if (!question) {
      warnings.push(`Skipped a malformed question in ${rel}.`);
      continue;
    }
    if (seen.has(question.id)) {
      warnings.push(`Duplicate id ${question.id} in ${rel} was skipped.`);
      continue;
    }
    seen.add(question.id);
    questions.push(question);
  }
}

export async function loadBankProgressive(
  onUpdate: (snapshot: BankSnapshot) => void,
  signal?: AbortSignal,
) {
  const indexUrl = dataUrl("index.json");
  const response = await fetch(indexUrl, { signal });
  if (!response.ok) {
    throw new Error(`Could not load ${indexUrl} (${response.status})`);
  }
  const index = (await response.json()) as DataIndex;
  if (!index || typeof index !== "object" || !Array.isArray(index.batches)) {
    throw new Error("data/index.json is missing a batches array");
  }
  if (!index.sources || typeof index.sources !== "object") {
    throw new Error("data/index.json is missing sources");
  }

  const files = dataFiles(index);
  const seen = new Set<string>();
  const questions: Question[] = [];
  const warnings: string[] = [];
  const questionCount =
    typeof index.questionCount === "number" ? index.questionCount : null;
  let lastEmit = 0;

  const emit = (loadedFiles: number, done: boolean, force = false) => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (!force && !done && now - lastEmit < 80) return;
    lastEmit = now;
    onUpdate({
      sources: index.sources,
      updatedAt: index.updatedAt ?? null,
      questionCount,
      questions: questions.slice(),
      warnings: warnings.slice(),
      loadedFiles,
      totalFiles: files.length,
      done,
    });
  };

  const loadFile = async (rel: string) => {
    try {
      const payload = await readPayload(rel, signal);
      appendQuestions(payload, rel, seen, questions, warnings);
    } catch (error) {
      if (signal?.aborted) throw error;
      warnings.push(
        `${rel} could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  if (files[0]) await loadFile(files[0]);
  emit(Math.min(1, files.length), files.length <= 1, true);

  const rest = files.slice(1);
  let loaded = Math.min(1, files.length);
  let cursor = 0;
  const workerCount = Math.min(LOAD_CONCURRENCY, rest.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < rest.length) {
        if (signal?.aborted) return;
        const indexInRest = cursor;
        cursor += 1;
        const rel = rest[indexInRest];
        if (!rel) return;
        await loadFile(rel);
        loaded += 1;
        emit(loaded, false);
      }
    }),
  );
  emit(files.length, true, true);
}

export function searchBlob(question: Question) {
  return [
    question.question,
    question.explanation ?? "",
    question.id,
    question.manualRef ?? "",
    ...(question.tags ?? []),
    ...(question.options ?? []).map((option) => option.text),
  ]
    .join(" ")
    .toLowerCase();
}

export function matchesFilters(question: Question, filters: Filters, blob: string) {
  if (filters.category !== "all" && question.category !== filters.category) return false;
  if (filters.type !== "all" && question.type !== filters.type) return false;
  if (filters.source !== "all" && question.source !== filters.source) return false;
  if (filters.aiOnly && !question.tags?.includes("AI")) return false;
  if (filters.licenceCode !== "all") {
    const codes = question.licenceCodes ?? [];
    if (codes.length > 0 && !codes.includes(filters.licenceCode)) return false;
  }
  const q = filters.search.trim().toLowerCase();
  return !(q && !blob.includes(q));
}
