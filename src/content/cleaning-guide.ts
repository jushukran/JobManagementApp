// The house cleaning standard: the order, products and kit described by an experienced cleaner on the
// team. Used for the "Add standard checklists" button and the Cleaner handbook, so both say the same thing.

export const STANDARD_CHECKLISTS: { name: string; items: string[] }[] = [
  {
    name: 'Standard clean',
    items: [
      'High dusting: frames, shelves, light fixtures, tops of cabinets',
      'Low dusting: baseboards, ledges, under furniture edges',
      'Counters, tables and chairs: multi-purpose spray, wipe dry',
      'Stainless steel appliances: wipe with mineral oil',
      'Kitchen sink and stovetop: degreaser (Simple Green), rinse and dry',
      'Bathroom sink, faucet and mirror',
      'Toilet inside and out: degreaser',
      'Tub and shower: magic eraser with water',
      'Empty garbage and recycling, fit new bags',
      'Vacuum all floors and rugs',
      "Mop hard floors: floor cleaner + Swiffer, or the client's mop and bucket with water",
      'Final walk-through, lights off, lock up',
    ],
  },
  {
    name: 'Bathroom (detailed)',
    items: [
      'High dusting: vents, light fixture, top of mirror and cabinets',
      'Mirror and glass: streak-free',
      'Sink, faucet and counter: degreaser, rinse and dry',
      'Toilet: bowl, seat, base and behind',
      'Tub and shower walls: magic eraser with water',
      'Wipe cabinet fronts and handles',
      'Baseboards and floor edges',
      'Empty bin, new bag',
      'Mop the floor',
    ],
  },
  {
    name: 'Kitchen (detailed)',
    items: [
      'High dusting: tops of cabinets and fridge, light fixtures',
      'Counters and backsplash: multi-purpose',
      'Stovetop and range hood: degreaser',
      'Stainless steel: mineral oil, wipe with the grain',
      'Microwave inside and out',
      'Sink and faucet: degreaser, rinse and dry',
      'Cabinet fronts and handles',
      'Empty garbage and recycling, new bags',
      'Vacuum, then mop',
    ],
  },
  {
    name: 'Airbnb turnover',
    items: [
      'Before photos of every room',
      'Strip beds and start laundry if on site',
      'Make beds with fresh linens',
      'Fresh towels in every bathroom',
      'Kitchen: dishes, counters, stovetop, sink, empty fridge of guest food',
      'Bathrooms: full clean (sink, toilet, tub, mirror)',
      'Restock: toilet paper, soap, coffee, garbage bags',
      'Check for damage or items left behind (report a problem if found)',
      'Empty all garbage and recycling',
      'Vacuum and mop',
      'After photos of every room',
      'Lock up and set the thermostat as the host asked',
    ],
  },
];

export type HandbookSection = { title: string; icon: string; points: string[] };

export const HANDBOOK: HandbookSection[] = [
  {
    title: 'Before you leave',
    icon: 'clipboard-list',
    points: [
      'Open the job and read "Before you go": do you need a key? Does the client have a vacuum, or a mop and bucket?',
      'If you need a key or supplies, start the day at the office.',
      'Restock at the office as you need to. Most of us go Monday, Wednesday and Friday; heavy days use more.',
    ],
  },
  {
    title: 'Your kit',
    icon: 'briefcase-business',
    points: [
      'Swiffer mop and the duster (they come apart to fit in your bag).',
      'Three brushes: the long thin one for tight gaps, a normal brush, and a toothbrush for detail.',
      'Magic eraser (white sponge), microfibre cloths, gloves.',
      'Garbage and recycling bags.',
      'Mineral oil, sanitizer, multi-purpose spray, floor cleaner, and degreaser (Simple Green).',
      'The small company vacuum when the client has none.',
    ],
  },
  {
    title: 'The order: top to bottom',
    icon: 'list-checks',
    points: [
      'High dusting first: walls, frames, shelves, light fixtures.',
      'Then low dusting: baseboards and ledges.',
      'Wipe all surfaces: counters, tables, chairs.',
      'Bathrooms and kitchen sinks with degreaser.',
      'Vacuum, then mop last so you never walk on a clean floor.',
      'Final walk-through before you leave.',
    ],
  },
  {
    title: 'Which product where',
    icon: 'spray-can',
    points: [
      'Multi-purpose: counters, tables, desks and everyday surfaces.',
      'Mineral oil: stainless steel (fridge, dishwasher, range).',
      'Degreaser (Simple Green): grease and hard stains in kitchens, sinks, toilets and bathrooms.',
      'Magic eraser with only water: tubs and scuffs.',
      "Floor cleaner with the Swiffer. With the client's mop and bucket, use water only.",
      'Never mix cleaning products.',
    ],
  },
  {
    title: 'Cloths',
    icon: 'layers',
    points: [
      'One cloth to clean, one to dry.',
      'Switch to a fresh cloth as soon as one gets wet or dirty.',
    ],
  },
  {
    title: 'On site',
    icon: 'house',
    points: [
      'Follow the "From the client" notes on the job.',
      'Only take photos where the job allows them. Airbnb jobs need before and after photos.',
      "Can't get in, found damage, or something's unsafe? Tap Report a problem and the office is told straight away.",
      'Call the office whenever you need help.',
    ],
  },
  {
    title: 'When you finish',
    icon: 'circle-check',
    points: [
      'Tick the checklist, then Check out & complete job.',
      'Lock up, and return any key to the office.',
    ],
  },
];
