// Versioned teaching content; old saved contexts keep their original contract.
export const TEACHING_SCHEMA = 2;
export const teachingFields = Object.freeze({
  meaning: { label: "这个知识点是什么", max: 400 },
  rule: { label: "公式或规律怎么理解", max: 600 },
  conditions: { label: "什么时候可以用", max: 400 },
  application: { label: "本题这一步怎样用", max: 600 },
});

const substance = (value) => value.normalize("NFKC").replace(/\[\d+\]/g, "").replace(/[^\p{L}\p{N}=+*/÷Ω]/gu, "").toLowerCase();
export function parseTeaching(value, invalid, title = "") {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !Object.hasOwn(teachingFields, key))
  )
    invalid("知识点具体讲解");
  const result = {};
  for (const [key, { max, label }] of Object.entries(teachingFields)) {
    if (
      typeof value[key] !== "string" ||
      !value[key].trim() ||
      value[key].length > max
    )
      invalid(label);
    const content = value[key].trim();
    const specific = substance(content);
    if (
      specific.length < 7 ||
      (title && specific === substance(title)) ||
      /^(?:该|本|这个)?(?:知识点|概念|公式|规律)(?:很重要|用于解题|用于本题|用于计算|用于解决问题|需要掌握)$/.test(specific)
    ) invalid(label + "不能只有名称或用途");
    result[key] = content;
  }
  return result;
}

export function teachingMarkdown(lesson) {
  return Object.entries(teachingFields)
    .map(([key, { label }]) => `**${label}**\n\n${lesson[key]}`)
    .join("\n\n");
}
