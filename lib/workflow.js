// The factory's definition as text, for a computer that does not have its files.


/** The definition as text, for a runner on another computer: every runner follows the board's own workflow. */
export function packDefinition(d            ) {
  return { name: d.name, repositories: d.repositories, start: d.start.name, builder: [...d.stages.values()].find((s) => s.worker === d.builder) .name, stages: [...d.stages.values()] }
}
export function unpackDefinition(p                                   )             {
  const stages = new Map(p.stages.map((s) => [s.name, s]))
  return { name: p.name, repositories: p.repositories, start: stages.get(p.start) , stages, builder: stages.get(p.builder) .worker }
}
