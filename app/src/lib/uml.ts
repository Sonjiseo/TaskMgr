/** PlantUML을 앱 안에서 그린다. 서버도 Java도 쓰지 않는다. 엔진이 크므로 처음 그릴 때 읽는다. */

interface Engine { renderToString(lines: string[], ok: (svg: string) => void, bad: (message: string) => void, options?: { dark?: boolean }): void }
let engine: Promise<Engine> | undefined;
const load = () => (engine ??= (async () => {
  const viz = await import('@plantuml/core/viz-global.js');
  Object.assign(globalThis, { PLANTUML_VIZ: 'default' in viz ? viz.default : viz });
  return (await import('@plantuml/core')) as Engine;
})().catch((e) => { engine = undefined; throw e; }));

const LANGS = ['plantuml', 'puml', 'uml'];
export const isUml = (language: unknown, text: string) => LANGS.includes(String(language).toLowerCase()) || (!language && /^\s*@start[a-z]+/.test(text));
/** 처음 넣는 예시 */
export const SAMPLE = '@startuml\n사용자 -> 서버 : 요청\n서버 --> 사용자 : 응답\n@enduml';

const KEEP = 60;
const done = new Map<string, Promise<string>>();
const running = new Set<Promise<unknown>>();

/** 그림의 SVG. 같은 내용은 다시 그리지 않는다. */
export function draw(source: string, dark: boolean): Promise<string> {
  const text = /^\s*@start/m.test(source) ? source : `@startuml\n${source}\n@enduml`, key = `${dark}${text}`;
  let out = done.get(key);
  if (!out) {
    out = load().then((e) => new Promise<string>((ok, bad) => e.renderToString(text.split('\n'), ok, bad, { dark })));
    done.set(key, out);
    if (done.size > KEEP) done.delete(done.keys().next().value!);
    const job = out.catch(() => done.delete(key)).finally(() => running.delete(job));
    running.add(job);
  }
  return out;
}
/** 그리고 있는 그림이 모두 끝날 때까지 기다린다 */
export const drawn = async () => { while (running.size) await Promise.all(running); };
