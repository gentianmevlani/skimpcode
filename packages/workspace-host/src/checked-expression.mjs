// Opt-in single-expression repair for small pure TypeScript functions.
// The caller owns authorization and provider selection. No hidden grader input.
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { applyWorkspaceEdits, readEditText } from './edit-precheck.mjs';

function parse(text) {
  const file=ts.createSourceFile('repair.ts',text,ts.ScriptTarget.ES2022,true);
  const fn=file.statements[0];
  if(file.parseDiagnostics.length || file.statements.length!==1 || !fn || !ts.isFunctionDeclaration(fn)
    || !fn.name || !fn.body || fn.body.statements.length!==1 || !ts.isReturnStatement(fn.body.statements[0])) return;
  const expr=fn.body.statements[0].expression;
  if(!expr) return;
  return {name:fn.name.text,start:expr.getStart(file),end:expr.end,arity:fn.parameters.length};
}

export function checkExamples(source, examples) {
  const fn=parse(source);
  if(!fn || !Array.isArray(examples) || examples.length<2 || examples.length>10 ||
    examples.some(e=>!Array.isArray(e?.args)||e.args.length!==fn.arity||!Object.hasOwn(e,'expected')) ||
    new Set(examples.map(e=>JSON.stringify(e.args))).size<2) return 'Supply at least two distinct examples with correct argument counts.';
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const runner=`
    const examples=${JSON.stringify(examples)};
    const exports={};
    new Function("exports",${JSON.stringify(js)})(exports);
    const results=examples.map(({args,expected})=>{
      const before=JSON.stringify(args);
      const actual=exports[${JSON.stringify(fn.name)}](...args);
      if(before!==JSON.stringify(args)) return "Input mutation";
      if(JSON.stringify(actual)!==JSON.stringify(expected)) return JSON.stringify({args,expected,actual});
      return null;
    });
    console.log(JSON.stringify(results));`;
  const cwd=mkdtempSync(join(tmpdir(),'skimp-examples-'));
  try {
    const result=spawnSync('deno',['run','--no-prompt','--no-config','--no-lock','--no-npm','--no-remote','--cached-only','--v8-flags=--max-old-space-size=128','-'],
      {cwd,input:runner,encoding:'utf8',timeout:3000,killSignal:'SIGKILL',maxBuffer:32768,
       env:{PATH:process.env.PATH,HOME:cwd,DENO_DIR:cwd,DENO_NO_UPDATE_CHECK:'1'}});
    if(result.error?.code==='ENOENT') throw Error('Deno required for behavioral checks');
    if(result.status!==0) return 'Execution failed';
    try {
      const results=JSON.parse(result.stdout);
      if(Array.isArray(results)&&results.length===examples.length) return results.every(r=>r===null) ? null : JSON.stringify(results).slice(0,500);
    } catch {}
    return 'Unexpected program output';
  } finally { rmSync(cwd,{recursive:true,force:true}); }
}

export async function repairExpression({workspaceRoot,path,prompt,generate,authorize,signal}) {
  const allowed=()=>!signal.aborted && authorize(path)===true;
  if(!allowed()) throw Error('Unauthorized');
  const before=readEditText(workspaceRoot,path);
  const fn=before && before.length<=8192 && parse(before);
  if(!fn) throw Error('Expected one small exported function with a single return expression');
  const instruction = `You are a TypeScript expert fixing a pure function. Do not use external tools.
Request: ${prompt}
Current file:
${before}
Infer the intended behavior from the request, including boundary cases. First work out three concrete test cases including a counterexample to the bug. Then write the complete corrected return expression using the original parameter names. No return keyword, semicolon, markdown, imports or mutation. ES2022. Keep the solution simple.
Output JSON only: {"examples":[{"args":[...],"expected":...},...],"expression":"..."}.
Each args array contains one entry per parameter. Wrap an array parameter in an outer array.`;
  const attempts=[];
  let feedback='';
  for(let i=0;i<3;i++) {
    if(!allowed() || readEditText(workspaceRoot,path)!==before) throw Error('Workspace changed or access expired');
    const response=await generate(instruction+feedback,signal);
    const attempt={usage:response.usage};
    attempts.push(attempt);
    let answer;
    try {answer=JSON.parse(response.text);} catch {}
    const expr=answer?.expression;
    let reason='Expected one corrected expression and concrete examples.';
    if(typeof expr==='string' && expr.length<=1024) {
      const replacement=expr.trim().replace(/;$/,'');
      const after=before.slice(0,fn.start)+replacement+before.slice(fn.end);
      const next=parse(after);
      if(after===before) reason='Expression unchanged. Correct the reported bug.';
      else if(next && next.start===fn.start && next.end===fn.start+replacement.length) {
        reason=checkExamples(after,answer.examples);
        if(!reason && checkExamples(before,answer.examples)===null) reason='All examples already pass on the broken implementation. Include a case that exposes the issue.';
        if(!reason) {
          const input={workspaceRoot,edits:[{path,before,after}],signal,checkAuthority:allowed};
          let result=await applyWorkspaceEdits(input);
          for(let n=0;result.status==='PENDING' && n<16 && allowed();n++) {
            await delay(75,undefined,{signal});
            result=await applyWorkspaceEdits(input);
          }
          if(result.status==='APPLIED' && result.ok && readEditText(workspaceRoot,path)===after) return {completed:true,attempts};
          if(result.status!=='REJECTED') throw Error(result.code);
          reason='TypeScript or contract check rejected this edit. '+result.code;
        }
      }
    }
    attempt.reason=reason;
    feedback='\nPrevious candidate: '+response.text.slice(0,900)+'\nCheck failed: '+reason+'\nRe-evaluate both expected values and implementation against the original request. Return corrected JSON.';
  }
  return {completed:false,attempts};
}
