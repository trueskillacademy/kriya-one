// Build it: what to get, the steps and the wiring. No prices: they differ too much from place to place.
export function guide(ctx) {
  const has = id => ctx.parts.some(p => p.id === id), only = l => l.filter(has), nums = (id, n) => Array.from({ length: n }, (_, i) => `${id}-${i + 1}`), topper = has('topper');
  const print = id => { const p = ctx.parts.find(q => q.id === id); return { name: p.name, qty: '1', kind: 'print', parts: [id], note: p.note }; };
  return {
    intro: 'Measure your servos, screen and sensor before printing. Sellers use the same names for slightly different sizes.',
    tools: ['3D printer with PLA, 0.2 mm layers, three walls', 'Small crosshead screwdriver', 'Soldering iron and thin wire, or short jumper leads', '2 and 3 mm drill bits, to clean the holes by hand', 'Double-sided foam tape and a little glue', 'Computer with a USB-C cable'],
    shop: [
      ...['body', 'base', 'yoke', 'head', 'cap', 'visor', 'holder', 'bow'].map(print), { name: 'Ears', qty: '2', kind: 'print', parts: ['ear-left', 'ear-right'] }, { name: 'Patting spot and two cheeks', qty: '1 set', kind: 'print', parts: ['pat', 'cheek-left', 'cheek-right'] }, ...(topper ? [print('topper')] : []),
      { name: 'ESP32-C3 SuperMini board', qty: '1', kind: 'buy', parts: ['esp32'], note: 'About 22.5 x 18 mm, USB-C.' }, { name: 'SG90 servo, with its arms and screws', qty: '2', kind: 'buy', parts: only(['servo-turn', 'servo-nod', 'horn-turn', 'horn-nod', 'horn-screw-turn', 'horn-screw-nod', 'turn-screw-1', 'turn-screw-2', 'nod-screw-1', 'nod-screw-2']), note: 'Case about 22.8 x 12.2 mm. A 1 mm difference is common.' },
      { name: 'OLED screen, 1.3 inch, 128 x 64, I2C', qty: '1', kind: 'buy', parts: ['oled', 'oled-glass'], note: 'Board 35.4 x 33.5 mm. Some boards are 40 mm wide and do not fit.' }, { name: 'VL53L0X distance sensor board', qty: '1', kind: 'buy', parts: ['sensor'], note: 'The long, narrow kind, about 25 x 10.7 mm.' }, { name: 'TTP223 touch pad board', qty: '1', kind: 'buy', parts: ['touch'], note: 'About 15 x 11 mm.', unproven: 'touch through 2.6 mm of plastic' },
      { name: 'Capacitor 470 µF, 10 V or more', qty: '1', kind: 'buy', parts: ['capacitor'] }, { name: 'Screws M2.5 x 10: three countersunk, two round head', qty: '5', kind: 'buy', parts: [...nums('base-screw', 3), ...nums('holder-screw', 2)] }, { name: 'Screw M3 x 12', qty: '1', kind: 'buy', parts: ['pivot'] }, { name: 'Rubber feet, 10 mm', qty: '4', kind: 'buy', parts: nums('foot', 4) },
      { name: 'USB-C cable and a 5 V, 2 A supply', qty: '1', kind: 'buy', parts: [] },
    ],
    stages: [
      { title: '1. Try the electronics on the table', note: 'Finding a fault is easy now and fiddly later.', steps: [
        { title: 'Wire the board, screen and sensor', parts: ['esp32', 'oled', 'oled-glass', 'sensor', 'touch'], text: 'Follow the wiring below. The screen and the sensor share the same two data wires.', pass: ['An I2C scan finds two addresses, usually 0x3C and 0x29', 'Your finger on the touch pad changes its reading'], fail: 'Swap SDA and SCL, then check 3.3 V.' },
        { title: 'Add the servos and the capacitor', parts: ['servo-turn', 'servo-nod', 'capacitor'], text: 'Servo power comes from the 5V pin, never from 3V3. Put the capacitor across 5V and GND, with its striped leg to GND.', pass: ['Both servos move to 90° and stay there', 'The board does not restart when they move'], fail: 'Use a stronger USB supply.' },
        { title: 'Leave both servos at 90°', parts: ['servo-turn', 'servo-nod'], text: 'This is straight ahead. Do not turn the shafts by hand after this.' },
      ] },
      { title: '2. Body', steps: [
        { title: 'Screw in the turning servo', parts: ['base', ...nums('turn-screw', 2)], text: 'Set the servo between the two posts, shaft in the middle of the plate. Use the two pointed screws from its bag.' },
        { title: 'Fix the board and the capacitor', parts: ['esp32', 'capacitor'], text: 'Board into its cradle, USB socket facing out, on foam tape. Tape the capacitor down in front of the servo.' },
        { title: 'Put on the shell', parts: ['body', ...nums('base-screw', 3)], text: 'Lead all head wires up through the big opening. Lower the shell, check that the USB plug fits, then put in three screws from below.' },
        { title: 'Feet and bow tie', parts: [...nums('foot', 4), 'bow'], text: 'Stick on the feet near the edge. Glue on the bow tie, front and centre.' },
      ] },
      { title: '3. Neck and arms', steps: [
        { title: 'Fit the double servo arm', parts: ['yoke', 'horn-turn'], text: 'Glue the servo arm flat under the neck, centred on the hole.' },
        { title: 'Put the neck on the body', parts: ['horn-screw-turn'], text: 'Lead the wires through the oval hole. Press the neck onto the shaft with the arms level left and right, then fix it with the small screw from above.', pass: ['It turns 80° each way by its servo', 'It does not rub on the body'], fail: 'Lift it off, turn it one tooth and try again.' },
      ] },
      { title: '4. Head', steps: [
        { title: 'Face, screen and sensor', parts: ['head', 'visor', 'oled', 'oled-glass', 'sensor'], text: 'Press the black frame into the front. Tape the sensor behind the upper slot and the screen below it. Peel the film off the sensor.', pass: ['The sensor sees through the slot, with nothing in its way'] },
        { title: 'Touch pad and patting spot', parts: ['touch', 'pat'], text: 'Tape the pad flat against the inside of the top, with no air gap. Glue the patting spot into its hollow above.', pass: ['A pat on the spot is felt'], fail: 'Sand the top thinner from inside, a little at a time.', unproven: 'touch through 2.6 mm of plastic' },
        { title: 'Nodding servo into its holder', parts: ['holder', 'servo-nod', ...nums('nod-screw', 2)], text: 'Slide the servo through the holder and fix it with its two screws.' },
        { title: 'Holder into the head', parts: nums('holder-screw', 2), text: 'Bring it in from the back, slide the shaft out through the round hole, then put in two screws from behind.' },
        { title: 'Hang the head between the arms', parts: ['horn-nod', 'pivot', 'horn-screw-nod'], text: 'Lay the single servo arm into its slot, pointing down. Ease the head in, press the shaft into the servo arm and fix it with the small screw. Then put the M3 screw through the other arm. Leave it just loose enough to nod.', pass: ['It nods 25° up and down', 'It stays up without power, or sinks slowly'] },
        { title: 'Close the back', parts: ['cap'], text: 'Leave a loop of wire long enough for the head to turn and nod. Push the back on.' },
        { title: only(['topper']).length ? 'Ears, cheeks and topper' : 'Ears and cheeks', parts: only(['ear-left', 'ear-right', 'cheek-left', 'cheek-right', 'topper']), text: 'Stick the ears over the screw heads with tape, so you can open it again. Glue on the cheeks and press in the topper.' },
      ] },
      { title: '5. Bring it to life', steps: [
        { title: 'Load its program', parts: ['esp32'], text: 'The program is not part of this design. Ask for one that follows the wiring below: search with slow sweeps, circle a little to find the stronger echo, smile when patted.', pass: ['It finds a ball about 20 cm away', 'It stops at 80° left and right and at 25° up and down'], fail: 'Slow the moves down before changing anything else.' },
        { title: 'Let it run for an hour', parts: ['servo-turn', 'servo-nod'], text: 'Stay nearby. Feel the servos and the USB plug from time to time.', pass: ['Nothing gets too hot to touch', 'The board does not restart'], fail: 'Unplug it, then look for a jammed or humming servo.' },
      ] },
    ],
    notes: [{ title: 'Which pin goes where', rows: [['Turning servo, signal', 'GPIO4'], ['Nodding servo, signal', 'GPIO5'], ['Screen and sensor, SDA', 'GPIO6'], ['Screen and sensor, SCL', 'GPIO7'], ['Touch pad, OUT', 'GPIO3'], ['Servos, red wire', '5V'], ['Screen, sensor, touch pad', '3V3'], ['Every black or brown wire', 'GND']] },
      { title: 'Good to know', points: ['GPIO2, 8 and 9 are left free, because the board reads them when it starts.', 'Print the arms lying down. Standing up, they snap between layers.', 'The sensor needs a clear view. A fingerprint on it shortens its range.'] }],
    wiring: {
      nodes: [
        { id: 'usb', label: 'USB supply', sub: '5 V, 2 A', col: 0, row: 0 }, { id: 'esp', label: 'ESP32-C3', sub: 'the brain', col: 1, row: 0, parts: ['esp32'] }, { id: 'cap', label: 'Capacitor', sub: '470 µF', col: 2, row: 0, parts: ['capacitor'] },
        { id: 'turn', label: 'Turn servo', sub: 'GPIO4', col: 0, row: 1, parts: ['servo-turn'] }, { id: 'nod', label: 'Nod servo', sub: 'GPIO5', col: 2, row: 1, parts: ['servo-nod'] }, { id: 'oled', label: 'Screen', sub: 'GPIO6 and 7', col: 1, row: 1, parts: ['oled', 'oled-glass'] },
        { id: 'tof', label: 'Distance', sub: 'GPIO6 and 7', col: 1, row: 2, parts: ['sensor'] }, { id: 'touch', label: 'Touch pad', sub: 'GPIO3', col: 2, row: 2, parts: ['touch'] },
      ],
      links: [
        { from: 'usb', to: 'esp', kind: 'power' }, { from: 'esp', to: 'cap', kind: 'power' }, { from: 'esp', to: 'turn', kind: 'power' }, { from: 'esp', to: 'nod', kind: 'power' }, { from: 'esp', to: 'turn', kind: 'signal' }, { from: 'esp', to: 'nod', kind: 'signal' },
        { from: 'esp', to: 'oled', kind: 'stop' }, { from: 'esp', to: 'oled', kind: 'signal' }, { from: 'oled', to: 'tof', kind: 'stop' }, { from: 'oled', to: 'tof', kind: 'signal' }, { from: 'tof', to: 'touch', kind: 'stop' }, { from: 'esp', to: 'touch', kind: 'signal' },
      ],
      kinds: { power: '5 V and GND, for the servos', stop: '3.3 V and GND, for the small boards', signal: 'Signal and data wires' },
      notes: ['The screen and the sensor share SDA and SCL, side by side, not one after the other.', 'Join every GND together.', 'Wire with the USB plug out.'],
    },
  };
}
