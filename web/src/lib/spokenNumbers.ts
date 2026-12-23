const small =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const scales = ["", "thousand", "million", "billion", "trillion", "quadrillion"];
function integer(n: number): string {
  if (n < 20) return small[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? " " + small[n % 10] : "");
  if (n < 1000) return small[Math.floor(n / 100)] + " hundred" + (n % 100 ? " and " + integer(n % 100) : "");
  let scale = 1;
  while (n >= 1000 ** (scale + 1)) scale++;
  const unit = 1000 ** scale;
  const rest = n % unit;
  return (
    integer(Math.floor(n / unit)) + " " + scales[scale] + (rest ? (rest < 100 ? " and " : " ") + integer(rest) : "")
  );
}
const ordinal: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};
const currencies: Record<string, string> = { $: "dollar", "£": "pound", "€": "euro" };
const digits = (s: string) => [...s].map((d) => small[Number(d)]).join(" ");
const pattern =
  /\{[^{}]*\}|(?:https?:\/\/|www\.)[^\s{}]+|[\w.+-]+@[\w.-]+|(?<=\d)[–—-](?=[$£€]?\d)|(?<![\p{L}\p{N}_])(-?)(?:([$£€])[ \t]*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(%|st|nd|rd|th|[kmb])?(?![\p{L}\p{N}_]|[.,]\d)/giu;
export function spokenNumbers(text: string): string {
  return text.replace(pattern, (match, sign, symbol, raw, suffix) => {
    if (!raw) return /^[-–—]$/.test(match) ? " to " : match;
    const [whole, fraction] = raw.replaceAll(",", "").split(".");
    const n = Number(whole);
    const unit = currencies[symbol];
    const ending = suffix?.toLowerCase();
    const prefix = sign ? "minus " : "";
    const amount = !Number.isSafeInteger(n) || (!unit && /^0\d/.test(whole)) ? digits(whole) : integer(n);
    const value = amount + (fraction ? " point " + digits(fraction) : "");
    const scale = ending === "k" ? "thousand" : ending === "m" ? "million" : ending === "b" ? "billion" : "";
    let result: string;
    if (scale && (unit || suffix === suffix.toUpperCase())) {
      result = value + " " + scale + (unit ? " " + unit + "s" : "");
    } else if (unit && (!fraction || fraction.length <= 2)) {
      const cents = Number((fraction || "").padEnd(2, "0"));
      const coins = symbol === "£" ? (cents === 1 ? "penny" : "pence") : cents === 1 ? "cent" : "cents";
      result = [
        n || !cents ? amount + " " + unit + (n === 1 ? "" : "s") : "",
        cents ? integer(cents) + " " + coins : "",
      ]
        .filter(Boolean)
        .join(" and ");
    } else if (unit) result = value + " " + unit + "s";
    else if (ending === "%") result = value + " percent";
    else if (scale) return match;
    else if (ending)
      result = value.replace(/[a-z]+$/, (w) => ordinal[w] ?? (w.endsWith("y") ? w.slice(0, -1) + "ieth" : w + "th"));
    else result = value;
    return prefix + result;
  });
}
