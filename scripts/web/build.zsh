#!/bin/zsh
# Builds the static (offline) site: vite build into web/dist, then checks the bundle.
# BASE_PATH defaults to /marble-lantern/ (the GitHub Pages project path). Exit 0 = built and all checks passed.
set -eu
root=${0:A:h:h:h}
cd $root/web
export BASE_PATH=${BASE_PATH:-/marble-lantern/}
if [[ ! -d node_modules/.bin ]]; then
  print -u2 "web:build: web/node_modules is missing; run 'devenv tasks run web:install' first"
  exit 1
fi
# Guards of ADR 0006, decision D12, before any work: a build with a signal URL (the online mode) is served from an origin root of its own and uses wss:. The default BASE_PATH
# above is the Pages project path, so a signal-URL build that forgets BASE_PATH=/ stops here.
node tooling/online-build-check.ts || exit 1
# ML_ONLINE_APP_URL (the link of the offline build to the online version; web/tooling/online-app-url.ts): an invalid value stops here, before any work. Unset or empty = no link.
node tooling/online-app-url-check.ts || exit 1
npm run --silent typecheck
$root/scripts/web/models.zsh
rm -rf dist
npm exec --no -- vite build

# Check 1: index.html refers to assets under the base path.
if ! perl -ne '$n++ if m{(?:src|href)="\Q'$BASE_PATH'\Eassets/}; END { exit($n ? 0 : 1) }' dist/index.html; then
  print -u2 "web:build: dist/index.html does not reference ${BASE_PATH}assets/"; exit 1
fi

# Check 2: the static build holds no Hilla client code. 'connect/' is the path of every Hilla endpoint call.
# The scan must be able to see something: it counts files and bytes, and looks for a string that must be there.
perl -e '
  my ($files, $bytes, $hits, $control) = (0, 0, 0, 0);
  for my $f (glob "dist/assets/*.js") {
    open my $h, "<:raw", $f or die "$f: $!"; local $/; my $s = <$h>;
    $files++; $bytes += length $s;
    # A hit inside a string literal that holds a space is prose (the Info topic "architecture" documents the server path and this very check);
    # a Hilla client call is a bare path without a space. Only the latter counts.
    my $n = 0;
    while ($s =~ m{connect/}g) {
      my $at = pos($s) - 8;
      my $from = rindex($s, q{"}, $at); my $to = index($s, q{"}, $at + 8);
      my $lit = ($from >= 0 && $to > $from) ? substr($s, $from, $to - $from) : "";
      $n++ unless $lit =~ /\s/;
    }
    $hits += $n; $control++ if $s =~ /Marble Lantern/;
    print STDERR "  $f: connect/ = $n\n";
  }
  die "web:build: the bundle scan saw no JavaScript file\n" unless $files && $bytes;
  die "web:build: the bundle scan did not find the control string (it reads the wrong files?)\n" unless $control;
  die "web:build: $hits occurrence(s) of connect/ in the static bundle\n" if $hits;
  print STDERR "web:build: bundle scan ok ($files files, $bytes bytes, 0 x connect/)\n";
'
# Check 3: the model files are in dist and verify against their manifest (as in scripts/web/models.zsh).
if [[ ! -d dist/models ]]; then print -u2 "web:build: dist/models is missing"; exit 1; fi
../scripts/models/pack-model.py verify --out dist/models

# Check 4: the entry chunk (the one index.html loads) holds no WebGPU code: the probe loads lazily and the backend lives in the worker.
# The control: some other chunk must contain 'requestAdapter', else the scan reads the wrong files or the probe vanished.
perl -e '
  open my $h, "<", "dist/index.html" or die "dist/index.html: $!"; local $/; my $html = <$h>; close $h;
  my ($entry) = $html =~ m{<script[^>]*\ssrc="[^"]*?(assets/[^"/]+\.js)"} or die "web:build: no entry script in dist/index.html\n";
  my ($in_entry, $elsewhere, $seen) = (0, 0, 0);
  for my $f (glob "dist/assets/*.js") {
    open my $c, "<:raw", $f or die "$f: $!"; my $s = <$c>; close $c; $seen++;
    my $n = () = $s =~ /requestAdapter/g;
    if ($f eq "dist/$entry") { $in_entry += $n } else { $elsewhere += $n }
  }
  die "web:build: entry chunk scan saw no file\n" unless $seen;
  die "web:build: the entry chunk dist/$entry contains requestAdapter (WebGPU code in the main bundle)\n" if $in_entry;
  die "web:build: no chunk contains requestAdapter (the control of the WebGPU scan failed)\n" unless $elsewhere;
  print STDERR "web:build: entry chunk $entry has no WebGPU code ($elsewhere x requestAdapter in other chunks)\n";
'
# Check 4b: the texts of the Info topics are not in the entry chunk (plan section 1.4). For every topic catalog, in both languages, the
# longest plain run (letters, digits, space, comma, full stop, hyphen; at least 20 characters) of its "lead" is the marker.
# The control: every marker must occur in some other chunk, else the scan reads the wrong files or the marker does not survive minification.
perl -MJSON::PP -e '
  open my $h, "<", "dist/index.html" or die "dist/index.html: $!"; local $/; my $html = <$h>; close $h;
  my ($entry) = $html =~ m{<script[^>]*\ssrc="[^"]*?(assets/[^"/]+\.js)"} or die "web:build: no entry script in dist/index.html\n";
  my %js;
  for my $f (glob "dist/assets/*.js") { open my $c, "<:raw", $f or die "$f: $!"; $js{$f} = <$c>; close $c; }
  die "web:build: info-text scan saw no file\n" unless %js;
  my ($markers, $leaks) = (0, 0);
  for my $lang (qw(en de)) {
    for my $f (sort glob "src/about/i18n/$lang/*.json") {
      next if $f =~ m{/(?:glossary|chrome|kit)\.json$};
      open my $j, "<:raw", $f or die "$f: $!"; my $raw = <$j>; close $j;
      my $lead = decode_json($raw)->{lead} // die "web:build: $f has no lead\n";
      utf8::encode($lead);
      my ($marker) = sort { length($b) <=> length($a) } ($lead =~ /([A-Za-z0-9 ,.-]{20,})/g);
      die "web:build: $f: the lead has no plain run of 20 characters for the scan\n" unless defined $marker;
      $markers++;
      my ($inside, $elsewhere) = (0, 0);
      for my $file (keys %js) { my $has = index($js{$file}, $marker) >= 0; if ($file eq "dist/$entry") { $inside += $has } else { $elsewhere += $has } }
      die "web:build: control failed: the marker of $f does not occur in any lazy chunk (\"$marker\")\n" unless $elsewhere;
      if ($inside) { print STDERR "web:build: the entry chunk contains the text of $f (\"$marker\")\n"; $leaks++ }
    }
  }
  die "web:build: $leaks topic catalog(s) leaked into the entry chunk\n" if $leaks;
  # every topic of ABOUT_TOPICS (but the glossary) has a catalog with a marker in both languages, so that a new topic cannot slip past the scan
  open my $r, "<", "src/about/routes.ts" or die "src/about/routes.ts: $!"; my $routes = do { local $/; <$r> }; close $r;
  my ($list) = $routes =~ /ABOUT_TOPICS = \[([^\]]*)\]/ or die "web:build: no ABOUT_TOPICS in routes.ts\n";
  my @topics = grep { $_ ne "glossary" } $list =~ /\x27([a-z-]+)\x27/g;
  die "web:build: ", scalar(@topics), " topics but $markers markers (expected two per topic)\n" unless $markers == 2 * @topics;
  print STDERR "web:build: info texts stay in the lazy chunks ($markers markers, none in dist/$entry)\n";
'
# Check 5: the installable app. index.html links the manifest and the apple-touch-icon under the base path, and dist/sw.js
# (written by web/tooling/pwa-plugin.ts) names index.html, the manifest, the default engine and the table in its precache.
perl -e '
  my $base = shift;
  open my $h, "<", "dist/index.html" or die "dist/index.html: $!"; local $/; my $html = <$h>; close $h;
  $html =~ m{<link rel="manifest" href="\Q${base}\Emanifest\.webmanifest"} or die "web:build: index.html does not link ${base}manifest.webmanifest\n";
  $html =~ m{<link rel="apple-touch-icon" href="\Q${base}\Eicons/apple-touch-icon\.png"} or die "web:build: index.html has no apple-touch-icon under $base\n";
  open my $s, "<", "dist/sw.js" or die "web:build: dist/sw.js is missing\n"; my $sw = <$s>; close $s;
  for my $want ("index.html", "manifest.webmanifest", "engines/java/engine-java.wasm", "tables/rows2.bin.gz") {
    die "web:build: dist/sw.js does not name $want\n" unless $sw =~ m{["\x60\x27]\Q$want\E["\x60\x27]}; # the minifier may quote with backticks
  }
  -f "dist/$_" or die "web:build: dist/$_ is missing\n" for qw(manifest.webmanifest icons/icon-192.png icons/icon-512.png icons/icon-maskable-512.png icons/apple-touch-icon.png);
  print STDERR "web:build: installable app ok (manifest linked under $base, sw.js precaches shell, engine and table)\n";
' $BASE_PATH
# The online mode (UI spec docs/plans/2026-12-15-online-ui.spec.md, "Code splitting, network and build"). A build has it only with a valid signal URL: VITE_ML_SIGNAL_URL.
# Markers: one plain run of each of a few texts of the online catalog (in both languages), the name of the online database and a class of the online styles. The shell texts and the lantern
# have markers too. The control: the markers must come out of the catalog (a marker the scan could not find in its source stops the build).
online_markers() {
  perl -MJSON::PP -e '
    local $/;
    my @markers = ("marble-lantern-online", "ml-ol-conn", "online.shell.chip");
    for my $lang (qw(en de)) {
      open my $h, "<:raw", "src/online/i18n/$lang.json" or die "web:build: src/online/i18n/$lang.json: $!\n"; my $cat = decode_json(<$h>); close $h;
      for my $key (qw(online.consent.layer1.title online.presence.unknown online.strip.offline.detail online.privacy.switch_off_text)) {
        my $text = $cat->{$key} // die "web:build: no key $key in the online catalog\n"; utf8::encode($text);
        my ($run) = sort { length($b) <=> length($a) } ($text =~ /([A-Za-z0-9 ,.-]{12,})/g);
        die "web:build: the text of $key has no plain run of 12 characters for the scan\n" unless defined $run;
        push @markers, $run;
      }
    }
    print "$_\n" for @markers;'
}
if [[ -z ${VITE_ML_SIGNAL_URL:-} ]]; then
  # Check 6: an offline build holds no tab "Online", no online key, no online text and no source of web/src/online/ or web/src/online-shell/ in any chunk or style.
  online_markers | perl -e '
    my @markers = map { chomp; $_ } <STDIN>; die "web:build: no markers for the online scan\n" unless @markers >= 8;
    my ($files, $bytes, @leaks) = (0, 0);
    for my $f (glob "dist/assets/*.js dist/assets/*.css dist/index.html dist/sw.js") {
      open my $h, "<:raw", $f or die "$f: $!"; local $/; my $s = <$h>; close $h; $files++; $bytes += length $s;
      for my $m (@markers) { push @leaks, "$f: $m" if index($s, $m) >= 0; }
    }
    die "web:build: the online scan saw no file\n" unless $files && $bytes;
    die "web:build: the offline build holds the online mode:\n  " . join("\n  ", @leaks) . "\n" if @leaks;
    print STDERR "web:build: offline build holds nothing of the online mode ($files files, $bytes bytes, " . scalar(@markers) . " markers, 0 hits)\n";'
  # Check 6c (UI spec criterion 11, rule 5): the markers above are texts and cannot see a source that holds none (a frozen empty record, a function that returns a constant). A build of its own with source maps
  # names the source of every output byte: no byte may come from web/src/online/, web/src/online-shell/ or the app's game host.
  rm -rf dist-maps
  npm exec --no -- vite build --sourcemap --manifest --outDir dist-maps --emptyOutDir > /dev/null
  node e2e/bundle/analyse.mjs dist-maps --offline
  rm -rf dist-maps
  # Check 6d: the link to the online version (ML_ONLINE_APP_URL; web/tooling/online-app-url-dist.ts). Without an address the build holds no marker of the link module (so it is byte-identical to a build
  # from before the link existed). With one, the address stands only as the url of the anchor in a JavaScript chunk: no fetch, no prefetch, no preconnect, no precache, no policy source, and no
  # placeholder text ships to visitors. The control: the markers must be in the build when the address is set.
  node tooling/online-app-url-dist-check.ts dist
else
  # Check 6 (control): a signal-URL build holds every marker, so that check 6 reads the right files and the markers survive minification.
  online_markers | perl -e '
    my @markers = map { chomp; $_ } <STDIN>; my $all = "";
    for my $f (glob "dist/assets/*.js dist/assets/*.css") { open my $h, "<:raw", $f or die "$f: $!"; local $/; $all .= <$h>; close $h; }
    my @missing = grep { index($all, $_) < 0 } @markers;
    die "web:build: the signal-URL build lacks markers of the online mode (the offline scan would see nothing): @missing\n" if @missing;
    print STDERR "web:build: signal-URL build holds all " . scalar(@markers) . " online markers\n";'
  # Check 6b (UI spec criterion 72): the eager chunks of the signal-URL build (the entry chunk and the chunks that index.html preloads) hold no online text, except the texts of the shell
  # (`online.shell.`), and no style of the online screens.
  online_markers | perl -e '
    my @markers = grep { $_ ne "online.shell.chip" } map { chomp; $_ } <STDIN>;
    open my $h, "<", "dist/index.html" or die "dist/index.html: $!"; local $/; my $html = <$h>; close $h;
    my %eager = map { $_ => 1 } ($html =~ m{(?:src|href)="[^"]*?(assets/[^"/]+\.js)"}g);
    die "web:build: no eager chunk found in dist/index.html\n" unless %eager;
    my @leaks;
    for my $f (sort keys %eager) { open my $c, "<:raw", "dist/$f" or die "dist/$f: $!"; my $s = <$c>; close $c; for my $m (@markers) { push @leaks, "$f: $m" if index($s, $m) >= 0; } }
    die "web:build: an eager chunk holds text of the online mode:\n  " . join("\n  ", @leaks) . "\n" if @leaks;
    print STDERR "web:build: eager chunks (" . join(", ", sort keys %eager) . ") hold no text of the online mode but the shell\n";'
  # Check 7: the operator's details (UI spec, "Texts and languages", rule 10): ML_PRIVACY_VALUES_FILE is set, lies outside the repository, has a value for every placeholder in angle
  # brackets, and no chunk holds one.
  node tooling/privacy-release-check.ts dist
  # Check 7b: a build with the online mode links to nothing (the address of the online version is the offline build's): the link module is not in it. ML_ONLINE_APP_URL is set to nothing for the scan.
  ML_ONLINE_APP_URL= node tooling/online-app-url-dist-check.ts dist
  # Check 8: the three tiers (web/e2e/bundle/analyse.mjs --tiers): no eager chunk holds a source of web/src/online/, no chunk of the local tier holds one of the network tier; it also prints the
  # sizes of the budgets of rule 5. The measurement build is a signal-URL build of its own.
  rm -rf dist-measure
  npm exec --no -- vite build --config e2e/bundle/vite.measure.config.ts --outDir dist-measure
  node e2e/bundle/analyse.mjs dist-measure --tiers
  rm -rf dist-measure
fi
print -u2 "web:build: dist/ is ready (base $BASE_PATH)"
