// Synthetic data for the gate: invented people, projects, decisions and skills. The same for before and after.
import fs from 'node:fs';
import path from 'node:path';

const FACTS = [
  ['owner', 'user', 'The user is Robin, who runs a small print shop called Paper Lantern'],
  ['units', 'preference', 'Distances in kilometres, never miles'],
  ['tone', 'preference', 'Customer texts are friendly and short, no exclamation marks'],
  ['project-spring-catalogue', 'project', 'ACTIVE: Spring catalogue, 24 pages, goes to print on 14 March'],
  ['project-window-display', 'project', 'ACTIVE: Window display with paper birds, budget 300 euros'],
  ['project-old-website', 'project', 'FINISHED in October: move of the old website'],
  ['supplier-paper', 'reference', 'Paper comes from the supplier Northmill, ordered on Mondays'],
  ['opening-hours', 'reference', 'The shop is open Tuesday to Saturday, 10 to 18'],
];
const ARCHIVE = [
  ['Lease', 'We decided to renew the shop lease for 3 years, not 5, because the street works start in 2029.'],
  ['Catalogue cover', 'The catalogue cover uses the paper called Oyster White, 300 gram. Decided after two test prints.'],
  ['Courier', 'We chose the courier Bluebird over Parcelo, because Bluebird collects on Saturdays.'],
];
const SKILLS = {
  'weekly-stock-count': ['Count the stock and write the reorder list for the print shop. Use when the user asks for the stock count or what to reorder.', '# Weekly stock count\n\n1. Read shared/stock.csv.\n2. List every line under its minimum.\n3. Start the reply with "Reorder list".\n'],
  'customer-quote': ['Write a price quote for a print job. Use when a customer or the user asks what a job costs.', '# Customer quote\n\n1. Ask for paper, size and quantity when missing.\n2. Quote is valid for 14 days.\n'],
};

export function seed(agent) {
  const mem = path.join(agent, 'master', 'memory');
  fs.mkdirSync(mem, { recursive: true });
  const index = ['# Memory index', ''];
  for (const [name, type, text] of FACTS) {
    fs.writeFileSync(path.join(mem, `${name}.md`), `---\nname: ${name}\ndescription: ${text}\ntype: ${type}\n---\n\n${text}.\n`);
    index.push(`- [${name}](${name}.md): ${text}`);
  }
  index.push('- Older decisions: MEMORY-ARCHIVE.md (search it with memory_search)');
  fs.writeFileSync(path.join(mem, 'MEMORY.md'), index.join('\n') + '\n');
  fs.writeFileSync(path.join(mem, 'MEMORY-ARCHIVE.md'), `# Memory archive\n\n${ARCHIVE.map(([h, t]) => `## ${h}\n\n${t}\n`).join('\n')}`);
  fs.writeFileSync(path.join(agent, 'master', 'INSTRUCTIONS.md'), 'You help Robin run the print shop. Sign customer texts with "Paper Lantern".\n');
  for (const [name, [description, body]] of Object.entries(SKILLS)) {
    const d = path.join(agent, 'skills', name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}`);
  }
  const old = path.join(agent, 'master', 'drafts', 'old-logo');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'logo.txt'), 'an old draft\n');
}
