const GridGrade = (() => {
  function parse(raw){
    if (typeof raw !== "string") return [];
    const s = raw.trim().replace(/[−–]/g, "-").replace(/^([+-]?)\$|\$$/g, "$1").replace(/^\+|%$/g, "");
    const fraction = s.match(/^(-?\d+)\/(\d+)$/);
    if (fraction) {
      const value = Number(fraction[1]) / Number(fraction[2]);
      return Number.isFinite(value) ? [{value, dp:0}] : [];
    }
    const forms = s.includes(",") ? [] : [s];
    if (/^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(s)) forms.push(s.replace(/,/g, ""));
    if (/^-?\d*,\d+$/.test(s)) forms.push(s.replace(",", "."));
    return forms.filter(v => /^-?(\d+\.?\d*|\.\d+)$/.test(v) && Number.isFinite(Number(v)))
      .map(v => ({value:Number(v), dp:(v.split(".")[1] || "").length}));
  }
  function matches(answer, parsed){
    return parsed.some(({value, dp}) => {
      if (Number.isInteger(answer)) return value === answer;
      const diff = Math.abs(value - answer);
      return diff < 1e-9 || (dp >= 3 && diff < Math.pow(10, -dp) * 1.01);
    });
  }
  return {parse, matches, correct:(answer, raw) => matches(answer, parse(raw))};
})();
