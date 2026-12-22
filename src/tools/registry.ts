// Every tool in the lab, in display order within each category.
import type { ToolDef } from './types.js';
import { wireTool } from './wire.js';
import { yagiTool } from './yagi.js';
import { arrayTool } from './array.js';
import { tlineTool } from './tline.js';
import { lmatchTool } from './lmatch.js';
import { stubTool } from './stub.js';
import { microstripTool } from './microstrip.js';
import { filterTool } from './filter.js';
import { cascadeTool } from './cascade.js';
import { spurTool } from './spur.js';
import { linkTool } from './link.js';
import { terrainTool } from './terrain.js';
import { multipathTool } from './multipath.js';
import { skywaveTool } from './skywave.js';
import { berTool } from './ber.js';
import { bpsampTool } from './bpsamp.js';

export const TOOLS: ToolDef[] = [
  wireTool, yagiTool, arrayTool,
  tlineTool, lmatchTool, stubTool, microstripTool,
  filterTool, cascadeTool, spurTool,
  linkTool, terrainTool, multipathTool, skywaveTool,
  berTool, bpsampTool,
];

export const TOOL_BY_ID = new Map(TOOLS.map((t) => [t.id, t]));

/** Ready-made chains of tools that hand results to each other. */
export const WORKFLOWS = [
  {
    id: 'beam-to-bits',
    title: 'From a beam to bits',
    blurb: 'Optimise a Yagi, match its feed, budget the link, read off the error rate.',
    steps: ['yagi', 'lmatch', 'link', 'ber'],
  },
  {
    id: 'over-the-hill',
    title: 'Over the hill',
    blurb: 'Draw the path, price the diffraction, see whether the link still closes.',
    steps: ['terrain', 'link', 'ber'],
  },
  {
    id: 'front-end',
    title: 'Build a front end',
    blurb: 'Design the preselector, cascade the receiver, feed its noise figure into the link.',
    steps: ['filter', 'cascade', 'link', 'ber'],
  },
  {
    id: 'cable-run',
    title: 'Down the cable',
    blurb: 'Model the antenna, see what the coax does to it, then match what arrives.',
    steps: ['wire', 'tline', 'lmatch'],
  },
];
