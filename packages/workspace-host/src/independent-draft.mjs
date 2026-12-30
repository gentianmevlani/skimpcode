// Hide the broken expression on the first draft so generated cases aren't anchored
// to the bug. Keep the declaration and the user's full request. Only pure functions.
export function independentDraft(generate) {
  return (prompt,signal)=>{
    const match=prompt.match(/Request: ([^\n]+)\nCurrent file:\n(export function [^(]+\([^\n]*\)) \{\n/);
    if(!match) return generate(prompt,signal);
    const feedback=prompt.indexOf('\nPrevious candidate:');
    const request=match[1];
    const question=`Implement this pure TypeScript function from its specification. Return only JSON. No tools.
${match[2]} { return EXPRESSION; }
${request}
Derive a correct one-line TypeScript expression, using only the parameters, no assignment and no mutation. Check the boundary where the answer changes. Give three test calls with expected results, including the boundary and both sides where applicable. Include edge cases. Each args array contains one item per parameter. For a single array parameter nest the array inside args.
JSON format: {"expression":"EXPRESSION","examples":[{"args":[...],"expected":...},{"args":[...],"expected":...},{"args":[...],"expected":...}]}`;
    return generate(question+(feedback<0?'':prompt.slice(feedback)),signal);
  };
}
