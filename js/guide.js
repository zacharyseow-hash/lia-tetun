// Field guide: offline help for travelling without technical support.
export const GUIDE_HTML = `
<p class="label">Before you leave (on Wi-Fi)</p>
<ol class="sum">
  <li>Install Lia: in Safari tap Share → <b>Add to Home Screen</b>. Always open Lia from that icon. Otherwise iPhone may delete Lia's offline files after 7 days without use.</li>
  <li>Settings → <b>Download</b> both speech packs (English, then Tetun).</li>
  <li>Settings → Offline readiness: every line should be green. Then tap <b>Run full self-test</b>.</li>
  <li>Turn on <b>Aeroplane mode</b>, reopen Lia from the Home Screen and run the self-test again. If it passes, Lia is ready.</li>
  <li>Take a power bank: speech recognition uses a lot of battery.</li>
</ol>
<p class="label">During conversations</p>
<ul class="sum">
  <li><b>Keep the screen on and Lia open.</b> iPhone stops the microphone when the screen locks or you switch apps. For long conversations, set Settings → Display &amp; Brightness → Auto-Lock to a long time.</li>
  <li>Hold the phone about an arm's length from the speaker, away from wind, engines and other voices.</li>
  <li>Tetun speech recognition is a beta: expect mistakes. Check important details (numbers, names, medicine, money) by asking again, typing, or using the Phrases tab.</li>
  <li>Green "Verified" means a trusted sentence. "Dictionary + grammar" is Lia's own word-by-word translation: good for the gist, not always natural English.</li>
  <li>Tap <b>Fix</b> (pencil) when a translation is wrong. Lia remembers the correction from then on.</li>
  <li>Use <b>Show large</b> (the square icon) to show a Tetun sentence to someone, and the Phrases tab for common needs.</li>
</ul>
<p class="label">If something goes wrong</p>
<ul class="sum">
  <li><b>"Didn't catch that"</b>: no clear speech was heard. Move closer, reduce background noise, speak a full sentence.</li>
  <li><b>Microphone blocked</b>: iPhone Settings → Safari (or Lia) → Microphone → Allow, then reopen Lia.</li>
  <li><b>Speech very slow</b>: close other apps. On older iPhones Lia uses a slower compatible engine; that is normal.</li>
  <li><b>Speech stops working / errors</b>: fully close Lia (swipe it away) and reopen it from the Home Screen. Then Settings → Run full self-test to see what's wrong.</li>
  <li><b>Recording stopped when the screen locked</b>: what was recorded is kept and translated. Start a new recording to continue.</li>
  <li><b>Read-aloud sounds wrong</b>: Tetun is read by an Indonesian phone voice; spelling-based pronunciation is approximate.</li>
  <li><b>Phone storage full</b>: Voices → Export for training, save the file, then delete old speakers or conversations you no longer need.</li>
</ul>
<p class="label">Keep your data safe</p>
<ul class="sum">
  <li>Every few days: Voices → <b>Back up learning</b>, and <b>Export for training</b> ("since last export"). Save the files to Files or iCloud Drive when you can.</li>
  <li>Everything stays on this phone until you export it. If the phone is lost, unexported recordings are lost too.</li>
  <li>If someone withdraws consent: Voices → tap the speaker → Delete speaker and all recordings.</li>
</ul>`;
