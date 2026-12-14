// ===== Rename the app here (also update "name"/"short_name" in manifest.webmanifest) =====
export const APP_NAME = 'EY Reader';
export const VERSION = '1.2.0';

// Offline neural TTS engine (Piper/VITS). Same files @diffusionstudio/vits-web uses.
export const ENGINE = {
  ORT_ESM: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/esm/ort.wasm.min.js',
  ORT_WASM_BASE: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/',
  PIPER_JS: 'https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/dist/piper-DeOu3H9E.js',
  PIPER_WASM: 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm',
  PIPER_DATA: 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data',
};
// Files to pin offline when a neural voice is downloaded
export const ENGINE_FILES = [
  ENGINE.ORT_ESM,
  ENGINE.ORT_WASM_BASE + 'ort-wasm-simd.wasm',
  ENGINE.PIPER_JS,
  ENGINE.PIPER_WASM,
  ENGINE.PIPER_DATA,
];

export const LIBS = {
  PDF: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  PDF_WORKER: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
  JSZIP: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
};

export const HF_BASE = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main';
export function voiceUrls(key) {
  // key like en_US-amy-medium -> en/en_US/amy/medium/en_US-amy-medium.onnx
  const [loc, name, quality] = key.split('-');
  const path = `${loc.split('_')[0]}/${loc}/${name}/${quality}/${key}.onnx`;
  return { model: `${HF_BASE}/${path}`, config: `${HF_BASE}/${path}.json` };
}

export const NEURAL_VOICES = [
  { key: 'en_US-amy-medium', name: 'Amy', desc: 'Female · American · warm', mb: 63 },
  { key: 'en_US-ryan-medium', name: 'Ryan', desc: 'Male · American · clear', mb: 63 },
  { key: 'en_GB-jenny_dioco-medium', name: 'Jenny', desc: 'Female · British · soft', mb: 63 },
  { key: 'en_GB-alan-medium', name: 'Alan', desc: 'Male · British · calm', mb: 63 },
];

export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

// Recording studio script. First STUDIO_TARGET are the core set; the rest are optional extras
// (more recordings = better clone). Mostly IEEE "Harvard" phonetically balanced sentences (public domain).
export const STUDIO_TARGET = 40;
export const STUDIO_SENTENCES = [
  'The birch canoe slid on the smooth planks.',
  'Glue the sheet to the dark blue background.',
  "It's easy to tell the depth of a well.",
  'These days a chicken leg is a rare dish.',
  'Rice is often served in round bowls.',
  'The juice of lemons makes fine punch.',
  'Where were you on the night of the big storm?',
  'The box was thrown beside the parked truck.',
  'Four hours of steady work faced us.',
  'A large size in stockings is hard to sell.',
  'The boy was there when the sun rose.',
  'A rod is used to catch pink salmon.',
  'What a wonderful surprise to see you here!',
  'The source of the huge river is the clear spring.',
  'Kick the ball straight and follow through.',
  'Help the woman get back to her feet.',
  'A pot of tea helps to pass the evening.',
  '"I never said that," she whispered, looking away.',
  'Smoky fires lack flame and heat.',
  "The soft cushion broke the man's fall.",
  'The salt breeze came across from the sea.',
  'The girl at the booth sold fifty bonds.',
  'In 1998, the company had only twelve workers and three small rooms.',
  'The small pup gnawed a hole in the sock.',
  'The fish twisted and turned on the bent hook.',
  'Press the pants and sew a button on the vest.',
  'The swan dive was far short of perfect.',
  'Could you please pass me the book on the table?',
  'The beauty of the view stunned the young boy.',
  'Two blue fish swam in the tank.',
  'Her purse was full of useless trash.',
  'The colt reared and threw the tall rider.',
  'It snowed, rained, and hailed the same morning.',
  'Read verse out loud for pleasure.',
  'Chapter one. It was the quiet hour just before the city woke up.',
  'Hoist the load to your left shoulder.',
  'Take the winding path to reach the lake.',
  'Note closely the size of the gas tank.',
  'Wipe the grease off his dirty face.',
  'Thank you for listening, and I hope you enjoyed the story.',
  // ---- optional extras ----
  'Mend the coat before you go out.',
  'The wrist was badly strained and hung limp.',
  'The stray cat gave birth to kittens.',
  'The young girl gave no clear response.',
  'The meal was cooked before the bell rang.',
  'What joy there is in living.',
  'A king ruled the state in the early days.',
  'The ship was torn apart on the sharp reef.',
  'Sickness kept him home the third week.',
  'The wide road shimmered in the hot sun.',
  'The lazy cow lay in the cool grass.',
  'Lift the square stone over the fence.',
  'The rope will bind the seven books at once.',
  'Hop over the fence and plunge in.',
  'The frosty air passed through the coat.',
  'The crooked maze failed to fool the mouse.',
  'Adding fast leads to wrong sums.',
  'The show was a flop from the very start.',
  'A saw is a tool used for making boards.',
  'The wagon moved on well oiled wheels.',
  'March the soldiers past the next hill.',
  'A cup of sugar makes sweet fudge.',
  'Place a rosebush near the porch steps.',
  'Both lost their lives in the raging storm.',
  'We talked of the side show in the circus.',
  'Use a pencil to write the first draft.',
  'He ran half way to the hardware store.',
  'The clock struck to mark the third period.',
  'A small creek cut across the field.',
  'The set of china hit the floor with a crash.',
  'This is a grand season for hikes on the road.',
  'The dune rose from the edge of the water.',
  'Those words were the cue for the actor to leave.',
  'A yacht slid around the point into the bay.',
  'The two met while playing on the sand.',
  'The ink stain dried on the finished page.',
  'The walled town was seized without a fight.',
  'The lease ran out in sixteen weeks.',
  'A tame squirrel makes a nice pet.',
  'The heart beat strongly and with firm strokes.',
  'The pearl was worn in a thin silver ring.',
  'The fruit peel was cut in thick slices.',
  'See the cat glaring at the scared mouse.',
  'There are more than two factors here.',
  'The hat brim was wide and too droopy.',
  'The grass curled around the fence post.',
  'Cut the pie into large parts.',
  'Men strive but seldom get rich.',
  'Always close the barn door tight.',
  'He lay prone and hardly moved a limb.',
  'The slush lay deep along the street.',
  'A wisp of cloud hung in the blue air.',
  'A pound of sugar costs more than eggs.',
  'The fin was sharp and cut the clear water.',
  'Bail the boat to stop it from sinking.',
  'The term ended in late June that year.',
  'Ten pins were set in order.',
  'The bill was paid every third week.',
  'Is it really true that you walked all the way home in the rain?',
  'Good morning! Today we begin a brand new adventure together.',
];
