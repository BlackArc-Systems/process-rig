// A typed stage result is JSON. These turn it into Markdown that a person can read.
const parse = (text) => {
  if (!/^\s*\{/.test(text ?? "")) return null;
  try { return JSON.parse(text); } catch { return null; }
};
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isEmpty = (value) => value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length);
const words = (key) => {
  const text = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return text[0].toUpperCase() + text.slice(1);
};
const plain = (value) => value === true ? "yes" : value === false ? "no" : String(value);
const line = (value) => (isObject(value) || Array.isArray(value) ? JSON.stringify(value) : plain(value)).replace(/\s*\n\s*/g, " ");
const heading = (item) => "### " + [item.id, item.category].filter(Boolean).join(" · ");

function question(item) {
  const options = (item.options ?? []).map((option) => isObject(option) && option.label
    ? "- **" + line(option.label) + (option.tradeoff ? ":** " + line(option.tradeoff) : "**") : "- " + line(option));
  return [heading(item), "**" + line(item.question) + "**", item.context, options.join("\n")];
}

function answer(item, questions) {
  const asked = questions.get(item.id);
  const notes = [item.confidence && words(item.confidence) + " confidence", item.flag && "Flagged for you to check"].filter(Boolean);
  return [heading({ ...item, category: item.category ?? asked?.category }), asked?.question, "**Answer:** " + plain(item.answer),
    item.why && "**Why:** " + item.why, notes.length && "*" + notes.join(" · ") + "*"];
}

function fields(value, questions) {
  return Object.entries(value).filter(([, item]) => !isEmpty(item)).flatMap(([key, item]) => {
    if (isObject(item)) return ["**" + words(key) + "**", ...fields(item, questions)];
    if (!Array.isArray(item)) return ["**" + words(key) + ":** " + plain(item)];
    if (item.every((entry) => isObject(entry) && entry.question)) return item.flatMap(question);
    if (item.every((entry) => isObject(entry) && entry.id && entry.answer !== undefined)) return item.flatMap((entry) => answer(entry, questions));
    if (item.every(isObject)) {
      return ["**" + words(key) + "**", ...item.flatMap((entry, index) => {
        const name = ["title", "name", "id", "category"].find((field) => entry[field]);
        const { [name]: title, ...rest } = entry;
        return ["### " + line(title ?? index + 1), ...fields(rest, questions)];
      })];
    }
    return ["**" + words(key) + "**", item.map((entry) => "- " + line(entry)).join("\n")];
  });
}

/** Every question in the typed results of a run, by id, so an answer can show what was asked. */
export function questionsIn(outputs) {
  return new Map(outputs.flatMap(({ text }) => parse(text)?.questions ?? []).filter((item) => item?.id).map((item) => [item.id, item]));
}

export function typedMarkdown(text, questions = new Map()) {
  const value = parse(text);
  return value ? fields(value, questions).filter(Boolean).join("\n\n") : text;
}
