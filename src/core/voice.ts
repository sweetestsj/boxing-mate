import { isRelativeBackendEndpoint } from './apiPath.js';
import { sanitizeCustomVoiceEndpoint } from './settings.js';
import {
  isValidVoiceProfileId,
  type CoachingCue,
  type FetchLike,
  type VoiceAdapter,
  type VoicePersonaId,
  type VoiceSpeakOptions,
} from './types.js';

export interface ElevenLabsVoiceSettings {
  readonly stability: number;
  readonly similarityBoost: number;
  readonly style: number;
  readonly useSpeakerBoost: boolean;
}

export interface VoicePersonaDefinition {
  readonly id: VoicePersonaId;
  readonly name: string;
  readonly description: string;
  readonly pitch: number;
  readonly rate: number;
  readonly preferredGender: 'male' | 'female' | 'neutral';
  readonly ttsInstructions: string;
  readonly elevenLabsSettings: ElevenLabsVoiceSettings;
}

export const VOICE_PERSONAS: Readonly<
  Record<VoicePersonaId, VoicePersonaDefinition>
> = Object.freeze({
  default_male: Object.freeze({
    id: 'default_male',
    name: 'Championship Hype',
    description:
      'Explosive, rhythmic fight-night swagger that keeps your hands flying.',
    pitch: 0.94,
    rate: 1.06,
    preferredGender: 'male',
    ttsInstructions:
      'Speak like a charismatic championship fight-night cornerman. Explosive, confident, rhythmic, punchy swagger. Deliver short clipped cues with electric energy and crisp emphasis.',
    elevenLabsSettings: Object.freeze({
      stability: 0.35,
      similarityBoost: 0.8,
      style: 0.65,
      useSpeakerBoost: true,
    }),
  }),
  default_female: Object.freeze({
    id: 'default_female',
    name: 'Iron Viper',
    description:
      'Sharp, fierce, high-tempo ringside coach demanding crisp speed.',
    pitch: 1.08,
    rate: 1.06,
    preferredGender: 'female',
    ttsInstructions:
      'Speak like a razor-sharp, fierce elite female boxing trainer. High tempo, commanding, crisp articulation, intense ringside focus with zero wasted words.',
    elevenLabsSettings: Object.freeze({
      stability: 0.4,
      similarityBoost: 0.8,
      style: 0.6,
      useSpeakerBoost: true,
    }),
  }),
  old_school_cornerman: Object.freeze({
    id: 'old_school_cornerman',
    name: 'Philly Cornerman',
    description:
      'Gritty, raspy, urgent classic gym trainer pushing chin protection and heart.',
    pitch: 0.84,
    rate: 1.08,
    preferredGender: 'male',
    ttsInstructions:
      'Speak like a gritty old-school Philadelphia gym cornerman between rounds. Raspy, street-smart, urgent warmth, calling the fighter kid with seasoned ringside authority.',
    elevenLabsSettings: Object.freeze({
      stability: 0.32,
      similarityBoost: 0.78,
      style: 0.7,
      useSpeakerBoost: true,
    }),
  }),
  calm_technician: Object.freeze({
    id: 'calm_technician',
    name: 'Ring Professor',
    description:
      'Surgical, composed, high-IQ tactical breakdown focused on angles and mechanics.',
    pitch: 0.96,
    rate: 0.95,
    preferredGender: 'neutral',
    ttsInstructions:
      'Speak like a surgical, world-class boxing tactician. Composed, measured, analytical, calm under fire, emphasizing mechanics, distance, and defensive geometry.',
    elevenLabsSettings: Object.freeze({
      stability: 0.68,
      similarityBoost: 0.82,
      style: 0.25,
      useSpeakerBoost: true,
    }),
  }),
  drill_sergeant: Object.freeze({
    id: 'drill_sergeant',
    name: 'No-Mercy Drill',
    description:
      'Intense, barked, relentless accountability with zero room for slack.',
    pitch: 0.8,
    rate: 1.12,
    preferredGender: 'male',
    ttsInstructions:
      'Speak like an intense, no-nonsense military boxing drill instructor. Barked cadence, relentless accountability, hard command presence, zero tolerance for dropped hands or lulls.',
    elevenLabsSettings: Object.freeze({
      stability: 0.28,
      similarityBoost: 0.75,
      style: 0.8,
      useSpeakerBoost: true,
    }),
  }),
  zen_counterpuncher: Object.freeze({
    id: 'zen_counterpuncher',
    name: 'Flow Counterpuncher',
    description:
      'Smooth, rhythmic, flow-state precision for relaxed speed and counter timing.',
    pitch: 0.94,
    rate: 0.98,
    preferredGender: 'neutral',
    ttsInstructions:
      'Speak with smooth, relaxed, rhythmic flow-state poise like a master counterpuncher. Cool cadence, effortless precision, breathing through exchanges and timing clean exits.',
    elevenLabsSettings: Object.freeze({
      stability: 0.58,
      similarityBoost: 0.82,
      style: 0.4,
      useSpeakerBoost: true,
    }),
  }),
  custom: Object.freeze({
    id: 'custom',
    name: 'Custom Voice',
    description:
      'Your own cloned or custom voice server configured in Advanced Audio.',
    pitch: 1.0,
    rate: 1.0,
    preferredGender: 'neutral',
    ttsInstructions:
      'Speak clearly as an athletic boxing coach with direct, motivating ringside delivery.',
    elevenLabsSettings: Object.freeze({
      stability: 0.45,
      similarityBoost: 0.8,
      style: 0.45,
      useSpeakerBoost: true,
    }),
  }),
});

export const VOICE_PERSONA_LIST: readonly VoicePersonaDefinition[] =
  Object.freeze([
    VOICE_PERSONAS.default_male,
    VOICE_PERSONAS.default_female,
    VOICE_PERSONAS.old_school_cornerman,
    VOICE_PERSONAS.calm_technician,
    VOICE_PERSONAS.drill_sergeant,
    VOICE_PERSONAS.zen_counterpuncher,
    VOICE_PERSONAS.custom,
  ]);

const PERSONA_TEMPLATES: Readonly<
  Record<VoicePersonaId, Readonly<Record<string, readonly string[]>>>
> = Object.freeze({
  default_male: Object.freeze({
    warning_30s: Object.freeze([
      '30 seconds! Championship rounds right here—step on the gas!',
      'Thirty left, champ! Turn up the heat and own this finish!',
      'Half a minute to go! Empty the clip and finish like a champion!',
    ]),
    warning_10s: Object.freeze([
      'Final 10! Empty the tank—let those hands fly!',
      'Ten seconds left! Bite down and sprint to the bell!',
      'Last ten, champ! Nonstop punches right through the bell!',
    ]),
    left_guard_drop: Object.freeze([
      'Lead hand high! Protect that chin, champ!',
      'Your left glove slipped—snap it right back to your cheek!',
      'Keep that lead hand glued high—do not invite the right!',
    ]),
    right_guard_drop: Object.freeze([
      'Right glove glued to the cheek—do not give away the hook!',
      'Your right hand drifted low—lock it back on your jaw!',
      'Protect against the left hook, champ—bring that right back up!',
    ]),
    left_guard_drop_punching: Object.freeze([
      'Your left hand dropped on that right—glue it to your cheek!',
      'Keep your lead glove anchored on your chin when you fire the cross!',
      'Do not drop the left while throwing the right—seal that side!',
    ]),
    right_guard_drop_punching: Object.freeze([
      'Your right hand dropped on that left—glue it to your cheek!',
      'Lock that right glove to your jaw every time you snap the jab!',
      'Do not drop your right when throwing the left—no free hooks!',
    ]),
    guard_drop_punching: Object.freeze([
      'Keep your free hand locked on your chin when you fire!',
      'Anchor the opposite glove to your cheek every time you punch!',
      'One hand fires, the other protects the jaw—tighten up, champ!',
    ]),
    left_heavy: Object.freeze([
      'All lefts right now—follow your jab with the right cross!',
      'You are jab-heavy, champ—drop the right hand behind it!',
      'Stop living on the left alone—let that 1-2 rip!',
    ]),
    right_heavy: Object.freeze([
      'Loading up the right—establish your left jab first!',
      'Too much right hand—pump that sharp left jab to set it up!',
      'Touch them with the left jab first before firing the power right!',
    ]),
    combo_flurry: Object.freeze([
      'Crisp 3-punch flurry—now slip off the line!',
      'Explosive combo, champ! Roll out clean and reset your guard!',
      'Love that burst! Now angle off before the counter comes!',
    ]),
    single_shots: Object.freeze([
      'Stop throwing one at a time—let the 1-2-3 rip with swagger!',
      'Four single shots in a row—chain your combinations together!',
      'Do not stop at one punch, champ—follow up in twos and threes!',
    ]),
    post_combo_head: Object.freeze([
      'Punch and roll out—do not stand in the pocket admiring it!',
      'Slip right after your last punch—get off the center line!',
      'Make your exit after the combo—never freeze in front!',
    ]),
    static_head: Object.freeze([
      'Snap and slip! Get your head off that center line!',
      'Your head is sitting still—give them a moving target, champ!',
      'Add lateral slips between punches—keep them guessing!',
    ]),
    crossed_feet: Object.freeze([
      'Do not cross your feet, champ! Keep that wide champion base!',
      'Reset your stance—keep shoulder-width balance under your hips!',
      'Step lead foot first, never let your ankles cross!',
    ]),
    flat_footed: Object.freeze([
      'Bounce on the balls of your feet—stay light and explosive!',
      'Your feet look planted—wake up your rhythm and cut angles!',
      'Stay on your toes, champ! Keep your weight spring-loaded!',
    ]),
    inactivity_lull: Object.freeze([
      'Too quiet! Touch them with the double jab and take over!',
      'Break that lull right now—snap a crisp 1-2 to restart!',
      'Do not stall out—keep your hands active in the pocket!',
    ]),
    good_rhythm: Object.freeze([
      'Lights-out rhythm and razor-sharp guard—keep cooking, champ!',
      'Airtight chin guard and electric output—own this round!',
      'Sharp pace, clean return to guard—keep pouring it on!',
    ]),
  }),
  default_female: Object.freeze({
    warning_30s: Object.freeze([
      'Thirty seconds left—raise the tempo and hunt!',
      'Half a minute left! Turn up the speed and press forward!',
      '30 seconds! Sharpen every combination and finish lethal!',
    ]),
    warning_10s: Object.freeze([
      'Ten seconds! Strike fast and finish lethal!',
      'Final ten! Unload sharp combos straight through the bell!',
      'Ten seconds left—hands flying, chin tucked, leave nothing!',
    ]),
    left_guard_drop: Object.freeze([
      'Snap your left straight back to your cheek—stay tight!',
      'Left hand dropped—seal your lead cheek immediately!',
      'Keep that left glove razor-high—do not expose your jaw!',
    ]),
    right_guard_drop: Object.freeze([
      'Lock that right glove to your jaw—zero openings!',
      'Your right hand slipped low—glue it back to your temple!',
      'Protect against the hook—keep your right hand pinned high!',
    ]),
    left_guard_drop_punching: Object.freeze([
      'Your left hand dropped on that right—pin it to your cheek!',
      'Anchor your left glove tight while driving the right cross!',
      'Do not drop the lead hand when firing the right—zero leaks!',
    ]),
    right_guard_drop_punching: Object.freeze([
      'Your right hand dropped on that left—lock it to your jaw!',
      'Glue your right glove to your cheek every time the jab fires!',
      'Do not leave your jaw open on the jab—right hand stays home!',
    ]),
    guard_drop_punching: Object.freeze([
      'Anchor your opposite hand to your cheek every time you strike!',
      'One hand fires, one hand guards—zero openings on offense!',
      'Keep your non-punching glove pinned high through every strike!',
    ]),
    left_heavy: Object.freeze([
      'All lefts right now—snap the right cross behind that jab!',
      'Too much lead hand—double up and fire the sharp right!',
      'Stop feeding only the left—chain your right hand right behind it!',
    ]),
    right_heavy: Object.freeze([
      'Loading the right too early—establish your left jab first!',
      'Too right-hand heavy—stick a crisp left jab to open lanes!',
      'Lead with the left jab first—set up that right cleanly!',
    ]),
    combo_flurry: Object.freeze([
      'Lethal flurry! Now cut an angle off the center line!',
      'Sharp 3-punch burst—slip and reset before they counter!',
      'Fast hands! Now roll off the line and keep your guard high!',
    ]),
    single_shots: Object.freeze([
      'Singles are too easy to read—chain your cross and hook behind it!',
      'Stop throwing one-offs—connect two and three-punch combinations!',
      'Make every entry a combo—follow the jab immediately!',
    ]),
    post_combo_head: Object.freeze([
      'Cut the angle right after your combo—never freeze in front!',
      'Slip immediately after your last punch—deny the counter!',
      'Punch and vanish off the line—do not linger in range!',
    ]),
    static_head: Object.freeze([
      'Slip off the line—make them miss!',
      'Your head is staying still—weave and force a miss!',
      'Move that head between exchanges—never stay centered!',
    ]),
    crossed_feet: Object.freeze([
      'Keep your stance wide—never bring your ankles together!',
      'Widen your base immediately—do not cross your feet!',
      'Maintain shoulder-width balance on every lateral step!',
    ]),
    flat_footed: Object.freeze([
      'Light on your toes! Cut angles and keep your feet moving!',
      'Your feet are stuck—spring off the balls of your feet!',
      'Stay mobile! Bounce, pivot, and keep your base alive!',
    ]),
    inactivity_lull: Object.freeze([
      'Break the pause—whip the jab twice and step in!',
      'Too long between exchanges—snap a sharp 1-2 right now!',
      'Reclaim the pace—flick the jab and restart your combinations!',
    ]),
    good_rhythm: Object.freeze([
      'Deadly speed and airtight guard—keep slicing!',
      'Razor-sharp combinations and clean defense—keep pressing!',
      'Crisp output and zero openings—stay relentless!',
    ]),
  }),
  old_school_cornerman: Object.freeze({
    warning_30s: Object.freeze([
      'Thirty seconds, kid! Put your foot on the gas!',
      'Half a minute, kid! Dig deep and take this round!',
      '30 seconds left, kid! Let those hands go and finish mean!',
    ]),
    warning_10s: Object.freeze([
      'Ten seconds! Bite down on the mouthpiece and let them go!',
      'Final ten, kid! Empty the bucket right to the bell!',
      'Ten seconds left! Nonstop combinations—leave it in the ring!',
    ]),
    left_guard_drop: Object.freeze([
      'Get that left up, kid! Keep your chin tucked!',
      'Your left glove is hanging low, kid—put it back on your cheek!',
      'Watch that lazy left, kid! Keep it high by your brow!',
    ]),
    right_guard_drop: Object.freeze([
      'Right hand on the phone, kid! Stop admire-watching!',
      'Pick up your right glove, kid—do not eat a left hook!',
      'Keep that right hand glued to your jaw, kid!',
    ]),
    left_guard_drop_punching: Object.freeze([
      'Your left dropped while throwing that right, kid—glue it up!',
      'Keep your lead glove on your chin when you throw the cross, kid!',
      'Quit dropping the left on your right hand, kid—protect your jaw!',
    ]),
    right_guard_drop_punching: Object.freeze([
      'Your right dropped on that jab, kid—keep it on the phone!',
      'Quit dropping your right when throwing the left, kid—a hook will flatten you!',
      'Anchor that right hand to your cheek when you jab, kid!',
    ]),
    guard_drop_punching: Object.freeze([
      'Quit dropping your other hand when you punch—a hook will flatten you!',
      'Keep your free glove glued to your jaw when you fire, kid!',
      'One hand out, one hand home on your chin, kid!',
    ]),
    left_heavy: Object.freeze([
      'All lefts right now, kid—throw the right cross behind that jab!',
      'You are throwing one-armed, kid—mix that right hand in!',
      'Stop just jabbing, kid—follow it up with the straight right!',
    ]),
    right_heavy: Object.freeze([
      'Loading up that right hand, kid—stick your left jab first!',
      'Quit telegraphing the right, kid—pump your left jab first!',
      'Earn the right hand with your left jab, kid!',
    ]),
    combo_flurry: Object.freeze([
      'There you go, kid—crisp flurry! Now slip off the line!',
      'Beautiful burst, kid! Roll out clean and tuck that chin!',
      'Now you are throwing combinations, kid—move your head after!',
    ]),
    single_shots: Object.freeze([
      'One punch at a time will not get it done, kid—put three together!',
      'Quit pot-shotting, kid—throw the 1-2-3 in bunches!',
      'Follow that single shot with a cross and hook, kid!',
    ]),
    post_combo_head: Object.freeze([
      'Punch and slip! Stop standing there like a heavy bag after you throw!',
      'Move your head right after that combo, kid—never admire your work!',
      'Roll off the center line after your punches, kid!',
    ]),
    static_head: Object.freeze([
      'Move that head! You are standing right in front of it!',
      'Do not leave your chin on a tee, kid—slip left and right!',
      'Quit being a stationary target, kid—make them miss!',
    ]),
    crossed_feet: Object.freeze([
      'Watch your feet, kid! Step lead foot first—do not cross them!',
      'Your ankles got tangled, kid—keep a wide boxing base!',
      'Never cross your feet, kid—widen up so you stay balanced!',
    ]),
    flat_footed: Object.freeze([
      'Quit standing in mud, kid! Stay up on your toes and bounce!',
      'Wake your feet up, kid—keep light on the balls of your feet!',
      'Stop planting your heels, kid! Bounce and cut angles!',
    ]),
    inactivity_lull: Object.freeze([
      'Quit waiting around—throw hands!',
      'Wake up, kid—snap a double jab and get back to work!',
      'Too quiet in there, kid—touch them and start punching!',
    ]),
    good_rhythm: Object.freeze([
      'Now you are cooking! Keep snapping that jab!',
      'That is championship rhythm, kid—keep cooking with tight guard!',
      'Crisp hands and clean chin protection, kid—keep cooking!',
    ]),
  }),
  calm_technician: Object.freeze({
    warning_30s: Object.freeze([
      'Thirty seconds remaining. Elevate cadence and own the pocket.',
      'Thirty seconds left. Increase combination density and seal exits.',
      'Half a minute left. Maintain clean mechanics at higher tempo.',
    ]),
    warning_10s: Object.freeze([
      'Ten seconds left. Crisp combinations, full guard return.',
      'Final ten seconds. High output without sacrificing defensive form.',
      'Ten seconds remaining. Finish with sharp, disciplined flurries.',
    ]),
    left_guard_drop: Object.freeze([
      'Left guard is drifting low. Reset to cheekbone height.',
      'Lead glove dropped below target. Return left to your cheekbone.',
      'Left side exposed. Raise your lead hand to cheekbone level.',
    ]),
    right_guard_drop: Object.freeze([
      'Right hand dropped below chin line. Seal the right side.',
      'Rear guard is drifting low. Anchor right glove to your jaw.',
      'Right side open to a lead hook. Reset to cheekbone height.',
    ]),
    left_guard_drop_punching: Object.freeze([
      'Left guard dropped during your right cross. Seal your lead cheek.',
      'Non-punching left drifted low on extension. Lock it to your jaw.',
      'Keep your lead glove fixed at cheekbone height as the right fires.',
    ]),
    right_guard_drop_punching: Object.freeze([
      'Right guard dropped on that left jab. Seal your rear cheek.',
      'Keep your right glove pinned to your jaw as the lead extends.',
      'Prevent the counter hook—anchor your right hand while jabbing.',
    ]),
    guard_drop_punching: Object.freeze([
      'Non-punching guard is dropping during extensions. Seal your opposite cheek.',
      'Maintain opposite-hand chin coverage throughout every punch extension.',
      'Return and anchor the idle glove to cheekbone height when firing.',
    ]),
    left_heavy: Object.freeze([
      'Left-heavy ratio detected. Follow your jab with the right cross.',
      'Output skewed to the lead side. Chain the rear straight behind it.',
      'Balance your attack—pair that active left jab with the right.',
    ]),
    right_heavy: Object.freeze([
      'Right-heavy output detected. Establish your left jab first.',
      'Over-relying on the rear hand. Measure range with the left jab.',
      'Set up your right hand by pumping crisp left jabs first.',
    ]),
    combo_flurry: Object.freeze([
      'Clean 3-punch sequence. Exit off the center line immediately.',
      'Well-connected combination. Add a defensive slip on retraction.',
      'Strong multi-punch rhythm. Pivot out and reset your guard.',
    ]),
    single_shots: Object.freeze([
      'Single-shot pattern detected. Link two to three punches per entry.',
      'Isolated punches are predictable. Chain a cross and hook behind the jab.',
      'Extend exchanges to two or three connected punches.',
    ]),
    post_combo_head: Object.freeze([
      'Static center-line exit after punching. Add a sharp slip on retraction.',
      'Head remained centered after your exchange. Angle off immediately.',
      'Complete each combination with a defensive head slot shift.',
    ]),
    static_head: Object.freeze([
      'Head is static on the center line. Add a slip on exit.',
      'Minimal head variance detected. Change slots between bursts.',
      'Avoid holding a fixed head position—mix slips and subtle weaves.',
    ]),
    crossed_feet: Object.freeze([
      'Base narrowed. Widen to shoulder width and preserve your stance.',
      'Ankles crossed during lateral motion. Step lead foot first.',
      'Restore shoulder-width stance geometry to maintain balance.',
    ]),
    flat_footed: Object.freeze([
      'Feet are planted. Re-engage ankle bounce and lateral pivots.',
      'Mobility dropped. Lighten your weight onto the balls of your feet.',
      'Avoid stationary heels—maintain rhythmic footwork spacing.',
    ]),
    inactivity_lull: Object.freeze([
      'Output paused. Re-establish range with a probing jab.',
      'Extended lull detected. Restart offense with a crisp 1-2.',
      'Resume active cadence—flick the jab and reclaim range.',
    ]),
    good_rhythm: Object.freeze([
      'Composed pace, clean mechanics, and disciplined guard.',
      'Strong rotational balance, active rhythm, and tight guard.',
      'High output paired with sound defensive geometry. Maintain.',
    ]),
  }),
  drill_sergeant: Object.freeze({
    warning_30s: Object.freeze([
      '30 seconds on the clock! Pick it up NOW—no coasting!',
      'Thirty seconds! Double the work rate—MOVE!',
      'Half a minute left! Dig in and sprint through the finish!',
    ]),
    warning_10s: Object.freeze([
      '10 seconds! All out! Give me everything you have left!',
      'Ten seconds! Nonstop punches—do NOT slow down!',
      'Final ten! Burn the clock out—HANDS FLYING!',
    ]),
    left_guard_drop: Object.freeze([
      'Hands UP! Get that left glove back on your chin NOW!',
      'Your left hand is sagging! Snap it HIGH immediately!',
      'Fix that left guard NOW—protect your chin!',
    ]),
    right_guard_drop: Object.freeze([
      'Right hand HIGH! Stop dropping your guard!',
      'Your right hand fell! Lock it onto your jaw NOW!',
      'Glue that right glove to your cheek—NO SLACK!',
    ]),
    left_guard_drop_punching: Object.freeze([
      'Your left hand dropped on that right! Keep it LOCKED!',
      'Do NOT drop the left when you fire the right—CHIN COVERED!',
      'Anchor that left glove to your jaw while throwing the cross!',
    ]),
    right_guard_drop_punching: Object.freeze([
      'Your right hand dropped on that left! Glue it to your cheek!',
      'Lock that right glove to your jaw when you jab—NOW!',
      'Stop dropping your right on the jab—ZERO OPENINGS!',
    ]),
    guard_drop_punching: Object.freeze([
      'Lock that idle hand to your jaw! Do not telegraph!',
      'Keep your opposite glove glued to your chin every punch!',
      'One strikes, one guards—NO DROPPED HANDS!',
    ]),
    left_heavy: Object.freeze([
      'All lefts right now—fire that right cross behind it NOW!',
      'You have two hands! Follow your jab with the right!',
      'Stop coasting on the left—launch the 1-2!',
    ]),
    right_heavy: Object.freeze([
      'Loading up the right! Snap your left jab FIRST!',
      'Quit throwing naked rights—set it up with the LEFT JAB!',
      'Pump that left jab first—DISCIPLINE!',
    ]),
    combo_flurry: Object.freeze([
      'Three-punch burst—GOOD! Now slip off that line!',
      'Strong flurry! Move your head on exit—NO FREE SHOTS!',
      'Keep those combinations coming and ROLL OUT!',
    ]),
    single_shots: Object.freeze([
      'One punch is lazy! Throw three-punch bursts—GO!',
      'Stop throwing singles! Chain the 1-2-3 RIGHT NOW!',
      'Four single shots is unacceptable—PUT THEM TOGETHER!',
    ]),
    post_combo_head: Object.freeze([
      'Punch and MOVE YOUR HEAD! Do not stand there!',
      'You froze after the combo! SLIP OFF THE LINE!',
      'Exit immediately after your last punch—NEVER STARE!',
    ]),
    static_head: Object.freeze([
      'Head off the line! You are a sitting target!',
      'MOVE YOUR HEAD! Stop keeping your chin in one spot!',
      'Slip and weave—make them miss!',
    ]),
    crossed_feet: Object.freeze([
      'Do NOT cross your feet! Reset your base RIGHT NOW!',
      'Widen your stance! Keep both feet under you!',
      'Fix your footwork—NEVER let your ankles cross!',
    ]),
    flat_footed: Object.freeze([
      'Wake those feet up! Up on your toes—MOVE!',
      'You are flat-footed! Bounce and cut angles NOW!',
      'Get off your heels! Light feet, sharp pivots!',
    ]),
    inactivity_lull: Object.freeze([
      'Why did you stop?! Double jab—MOVE!',
      'Zero coasting! Break the silence with a 1-2 NOW!',
      'Hands UP and WORK—break that lull immediately!',
    ]),
    good_rhythm: Object.freeze([
      'Outstanding output! Keep that guard locked and drive!',
      'Relentless pace and iron guard—STAY ON IT!',
      'That is the standard! High volume, tight defense—DRIVE!',
    ]),
  }),
  zen_counterpuncher: Object.freeze({
    warning_30s: Object.freeze([
      'Thirty seconds. Breathe deep and pick up your flow.',
      'Half a minute left. Stay relaxed and elevate your cadence.',
      'Thirty seconds remaining. Let smooth combinations glide.',
    ]),
    warning_10s: Object.freeze([
      'Final ten. Stay loose, snap sharp, finish clean.',
      'Ten seconds. Loose shoulders, fast hands, clean finish.',
      'Last ten seconds. Flow straight through the bell.',
    ]),
    left_guard_drop: Object.freeze([
      'Float your left hand softly back to your cheek.',
      'Let your lead glove settle gently home at eye level.',
      'Relax and bring your left hand high to protect your jaw.',
    ]),
    right_guard_drop: Object.freeze([
      'Keep your right glove resting home on your jaw.',
      'Let your right hand return effortlessly to your cheek.',
      'Stay balanced—keep that rear glove resting on your temple.',
    ]),
    left_guard_drop_punching: Object.freeze([
      'Keep your left resting home while the right hand glides out.',
      'Let the right extend smoothly without dropping your left guard.',
      'Anchor your lead hand softly at your cheek on every cross.',
    ]),
    right_guard_drop_punching: Object.freeze([
      'Keep your right hand resting home as the left jab flows.',
      'Let your jab snap freely while your right seals your jaw.',
      'Stay balanced—rear glove stays glued as the lead reaches out.',
    ]),
    guard_drop_punching: Object.freeze([
      'Stay balanced—keep your rear hand home while the lead flows.',
      'Anchor the non-punching hand gently to your chin on every strike.',
      'Effortless offense always keeps one hand home on guard.',
    ]),
    left_heavy: Object.freeze([
      'All lefts right now—let the right cross flow behind your jab.',
      'Balance the rhythm—pair that smooth left with a relaxed right.',
      'Follow the lead jab with the rear straight in one breath.',
    ]),
    right_heavy: Object.freeze([
      'Too eager with the right—touch lightly with the left jab first.',
      'Let a crisp left jab open the door before the right arrives.',
      'Breathe and establish the left jab to set up your counter.',
    ]),
    combo_flurry: Object.freeze([
      'Smooth 3-punch flurry—now glide off the center line.',
      'Effortless combination. Exhale and slip clean off angle.',
      'Clean flow! Let your head drift off center right after.',
    ]),
    single_shots: Object.freeze([
      'Let the hands flow in twos and threes—stay loose.',
      'Connect your strikes seamlessly—follow one with two more.',
      'Avoid pausing after one punch; chain a smooth 1-2-3.',
    ]),
    post_combo_head: Object.freeze([
      'Exhale and glide off the line right after every exchange.',
      'Never pause on center after punching—slip like water.',
      'Complete each burst with a relaxed head roll off angle.',
    ]),
    static_head: Object.freeze([
      'Slip off center like water—do not stay where you threw.',
      'Let your head sway naturally between exchanges.',
      'Stay elusive—move smoothly off the center line.',
    ]),
    crossed_feet: Object.freeze([
      'Stay grounded—keep your stance wide and balanced as you glide.',
      'Keep space between your feet so every pivot feels effortless.',
      'Avoid crossing your ankles—step cleanly in your stance.',
    ]),
    flat_footed: Object.freeze([
      'Float on the balls of your feet—let every step flow smoothly.',
      'Release the tension in your heels and bounce lightly.',
      'Stay buoyant on your toes so angles open naturally.',
    ]),
    inactivity_lull: Object.freeze([
      'Find your rhythm again—flick a relaxed probe jab.',
      'Breathe and restart your cadence with a loose double jab.',
      'Break the quiet gently—tap the jab and flow forward.',
    ]),
    good_rhythm: Object.freeze([
      'Effortless flow, smooth exits, and clean guard.',
      'Relaxed speed, poised stance, and tight chin defense.',
      'Clean rhythm and crisp balance—stay in the pocket.',
    ]),
  }),
  custom: Object.freeze({
    warning_30s: Object.freeze([
      '30 seconds left! Pick up the pace!',
      'Thirty seconds remaining—step up your output!',
      'Half a minute left! Keep your combinations sharp!',
    ]),
    warning_10s: Object.freeze([
      '10 seconds! Finish strong!',
      'Ten seconds left—push the pace to the bell!',
      'Final ten seconds! Nonstop hands, tight guard!',
    ]),
    left_guard_drop: Object.freeze([
      'Left hand up! Protect your chin.',
      'Your left glove dropped—bring it back to cheekbone height.',
      'Keep your lead hand high to block counter rights!',
    ]),
    right_guard_drop: Object.freeze([
      'Right hand up! Keep your guard tight.',
      'Your right hand dropped—glue it back to your cheek!',
      'Raise your right glove to protect against the left hook!',
    ]),
    left_guard_drop_punching: Object.freeze([
      'Keep your left hand tight on your chin while throwing the right!',
      'Do not drop your lead hand when you throw the right cross!',
      'Anchor your left glove to your jaw on every right punch!',
    ]),
    right_guard_drop_punching: Object.freeze([
      'Keep your right hand glued to your cheek when throwing the left!',
      'Do not drop your rear hand while firing your left jab!',
      'Anchor your right glove high whenever your left hand extends!',
    ]),
    guard_drop_punching: Object.freeze([
      'Keep your opposite hand up to protect your chin while punching.',
      'Anchor your free hand to your cheek on every punch.',
      'Never drop your guard hand while throwing with the other!',
    ]),
    left_heavy: Object.freeze([
      'Mix in your right hand—follow that left jab with a crisp cross!',
      'Too many lefts in a row—add the straight right behind it!',
      'Balance your offense by throwing the right cross after your jab!',
    ]),
    right_heavy: Object.freeze([
      'Set up your right hand—snap your left jab first!',
      'Too right-hand heavy—stick the left jab before firing power!',
      'Pump your left jab first instead of loading up the right!',
    ]),
    combo_flurry: Object.freeze([
      'Nice 3-punch flurry—move your head off the line now!',
      'Great combination! Slip or angle out right after throwing.',
      'Clean multi-punch flurry—reset your guard and keep moving!',
    ]),
    single_shots: Object.freeze([
      'Chain your punches—follow the jab with combinations!',
      'Stop throwing one at a time—connect twos and threes!',
      'Follow your single shots with a cross and hook!',
    ]),
    post_combo_head: Object.freeze([
      'Slip off the center line immediately after every combo.',
      'Move your head right after your last punch—do not freeze!',
      'Exit off angle after punching so you avoid counters.',
    ]),
    static_head: Object.freeze([
      'Move your head off the center line!',
      'Add head slips between punches—stay hard to hit!',
      'Do not keep your head stationary on the center line!',
    ]),
    crossed_feet: Object.freeze([
      'Do not cross your feet—keep a shoulder-width boxing stance!',
      'Widen your base—never bring your ankles crossed together!',
      'Step cleanly without crossing your feet!',
    ]),
    flat_footed: Object.freeze([
      'Stay light on the balls of your feet and keep moving!',
      'Bounce lightly on your toes—do not stay flat-footed!',
      'Keep your feet active and pivot between exchanges!',
    ]),
    inactivity_lull: Object.freeze([
      'Keep working—snap your jab!',
      'Break the lull—throw a crisp 1-2 to reset your pace!',
      'Stay busy—touch them with a double jab!',
    ]),
    good_rhythm: Object.freeze([
      'Great pace and guard discipline—keep it up!',
      'Sharp combinations and tight defense—stay steady!',
      'Clean rhythm and high guard—keep working!',
    ]),
  }),
});

function selectVariationIndex(cueId: string, poolLength: number): number {
  if (poolLength <= 1 || typeof cueId !== 'string') {
    return 0;
  }
  const match = /(\d+)$/.exec(cueId);
  if (!match) {
    return 0;
  }
  const digits = match[1];
  if (/^0+$/.test(digits)) {
    return 0;
  }
  let valueMod = 0;
  for (let i = 0; i < digits.length; i += 1) {
    valueMod = (valueMod * 10 + (digits.charCodeAt(i) - 48)) % poolLength;
  }
  return (valueMod + poolLength - 1) % poolLength;
}

/**
 * Formats a coaching cue into persona-tailored spoken text with deterministic
 * variation selected from `cue.id`'s numeric suffix.
 * Falls back cleanly to `cue.text` if no specific template matches `issueKey`.
 */
export function formatCueForPersona(
  cue: CoachingCue,
  persona: VoicePersonaId,
): string {
  const templates = Object.prototype.hasOwnProperty.call(
    PERSONA_TEMPLATES,
    persona,
  )
    ? PERSONA_TEMPLATES[persona]
    : PERSONA_TEMPLATES.default_male;
  if (
    cue.issueKey &&
    Object.prototype.hasOwnProperty.call(templates, cue.issueKey)
  ) {
    const pool = templates[cue.issueKey];
    if (Array.isArray(pool) && pool.length > 0) {
      const idx = selectVariationIndex(cue.id, pool.length);
      return pool[idx];
    }
  }
  return cue.text;
}

/**
 * Returns the primary (index 0) spoken phrase for each core live coaching cue key
 * for the requested persona (defaults to `'custom'`). Reused by server voice-profile
 * pre-warming so cached cue strings stay strictly in sync with live coaching.
 */
export function getPrimaryPersonaCuePhrases(
  persona: VoicePersonaId = 'custom',
): string[] {
  const templates = Object.prototype.hasOwnProperty.call(
    PERSONA_TEMPLATES,
    persona,
  )
    ? PERSONA_TEMPLATES[persona]
    : PERSONA_TEMPLATES.custom;
  const phrases: string[] = [];
  for (const pool of Object.values(templates)) {
    if (Array.isArray(pool) && pool.length > 0 && typeof pool[0] === 'string') {
      phrases.push(pool[0]);
    }
  }
  return phrases;
}

/**
 * Silent `VoiceAdapter` used when voice is muted or in headless environments.
 */
export class NoopVoiceAdapter implements VoiceAdapter {
  readonly id = 'noop';

  isSupported(): boolean {
    return true;
  }

  unlock(): void {
    // No-op
  }

  async speak(_text: string, _options?: VoiceSpeakOptions): Promise<void> {
    // Silent no-op
  }

  stop(): void {
    // No-op
  }
}

export interface HttpTtsVoiceAdapterOptions {
  endpoint?: string;
  apiKey?: string;
  getAccessPin?: () => string | null;
  onUnauthorized?: () => void;
  fetch?: FetchLike;
  timeoutMs?: number;
  onAudioPayload?: (
    audio: ArrayBuffer,
    contentType: string,
  ) => Promise<void> | void;
}

const DEFAULT_TTS_TIMEOUT_MS = 5000;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

/**
 * Pluggable HTTP TTS `VoiceAdapter` ready for ElevenLabs, OpenAI TTS, or a custom TTS proxy.
 * Accepts an injectable `fetch` implementation so core stays 100% DOM-free.
 */
export class HttpTtsVoiceAdapter implements VoiceAdapter {
  readonly id = 'http-tts';
  private readonly endpoint: string;
  private readonly apiKey?: string;
  private readonly getAccessPin?: () => string | null;
  private readonly onUnauthorized?: () => void;
  private readonly fetchFn?: FetchLike;
  private readonly timeoutMs: number;
  private readonly onAudioPayload?: (
    audio: ArrayBuffer,
    contentType: string,
  ) => Promise<void> | void;

  private activeControllers = new Set<AbortController>();
  private stopGeneration = 0;

  constructor(options?: HttpTtsVoiceAdapterOptions) {
    this.endpoint = sanitizeCustomVoiceEndpoint(options?.endpoint ?? '');
    this.apiKey = options?.apiKey;
    this.getAccessPin = options?.getAccessPin;
    this.onUnauthorized = options?.onUnauthorized;
    this.fetchFn =
      options?.fetch ??
      (typeof globalThis.fetch === 'function'
        ? (globalThis.fetch.bind(globalThis) as FetchLike)
        : undefined);
    this.timeoutMs =
      typeof options?.timeoutMs === 'number' &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_TTS_TIMEOUT_MS;
    this.onAudioPayload = options?.onAudioPayload;
  }

  isSupported(): boolean {
    return Boolean(this.fetchFn) && this.endpoint !== '';
  }

  unlock(): void {
    // HTTP TTS does not require browser Web Speech gesture unlocking.
  }

  async speak(text: string, options?: VoiceSpeakOptions): Promise<void> {
    const trimmedText = text.trim();
    if (trimmedText === '') {
      return;
    }

    const hasOverride =
      typeof options?.customEndpoint === 'string' &&
      options.customEndpoint.trim() !== '';
    const targetEndpoint = hasOverride
      ? sanitizeCustomVoiceEndpoint(options?.customEndpoint)
      : this.endpoint;

    if (!this.fetchFn) {
      throw new Error('HTTP TTS fetch implementation is not available.');
    }
    if (targetEndpoint === '') {
      throw new Error('HTTP TTS endpoint is missing or invalid.');
    }

    if (options?.interrupt !== false) {
      this.stop();
    }

    const myGeneration = this.stopGeneration;
    const personaId = options?.persona ?? 'custom';
    const preset = Object.prototype.hasOwnProperty.call(
      VOICE_PERSONAS,
      personaId,
    )
      ? VOICE_PERSONAS[personaId]
      : VOICE_PERSONAS.custom;

    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (controller) {
      this.activeControllers.add(controller);
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const cancellationPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error(`HTTP TTS request timed out after ${this.timeoutMs}ms`));
        controller?.abort();
      }, this.timeoutMs);

      if (controller) {
        onAbort = () => {
          reject(new Error('HTTP TTS request aborted'));
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
      }
    });

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }
      const allowPinAuth = isRelativeBackendEndpoint(targetEndpoint);
      if (allowPinAuth) {
        const rawPin = this.getAccessPin?.();
        if (
          typeof rawPin === 'string' &&
          !CONTROL_CHAR_RE.test(rawPin) &&
          rawPin.trim() !== ''
        ) {
          headers['X-Boxing-Mate-Pin'] = rawPin.trim();
        }
      }

      const payload: Record<string, unknown> = {
        text: trimmedText,
        persona: personaId,
        rate: options?.rate ?? preset.rate,
        pitch: options?.pitch ?? preset.pitch,
        volume: options?.volume ?? 1,
      };
      if (isValidVoiceProfileId(options?.voiceProfileId)) {
        payload.voiceProfileId = options.voiceProfileId;
      }

      const response = await Promise.race([
        this.fetchFn(targetEndpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller?.signal,
        }),
        cancellationPromise,
      ]);

      if (controller?.signal.aborted || myGeneration !== this.stopGeneration) {
        throw new Error('HTTP TTS request aborted');
      }

      if (!response.ok) {
        if (allowPinAuth && response.status === 401) {
          this.onUnauthorized?.();
        }
        throw new Error(`HTTP TTS request failed with status ${response.status}`);
      }

      if (this.onAudioPayload && typeof response.arrayBuffer === 'function') {
        const audio = await Promise.race([
          response.arrayBuffer(),
          cancellationPromise,
        ]);
        if (controller?.signal.aborted || myGeneration !== this.stopGeneration) {
          throw new Error('HTTP TTS request aborted');
        }
        await this.onAudioPayload(audio, 'audio/mpeg');
      }
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
      if (controller) {
        if (onAbort) {
          controller.signal.removeEventListener('abort', onAbort);
        }
        this.activeControllers.delete(controller);
      }
    }
  }

  stop(): void {
    this.stopGeneration += 1;
    const controllers = Array.from(this.activeControllers);
    this.activeControllers.clear();
    for (const controller of controllers) {
      controller.abort();
    }
  }
}
