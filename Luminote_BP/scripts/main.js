import { world, system } from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

const START_TIME = Date.UTC(2026, 10, 30, 15, 0, 0);
const END_TIME = Date.UTC(2026, 11, 25, 15, 0, 0);

const SONGS = [
    { id: "luminote.xmassong01", seconds: 189.6235 },
    { id: "luminote.xmassong02", seconds: 194.3635 },
    { id: "luminote.xmassong03", seconds: 173.7435 },
    { id: "luminote.xmassong04", seconds: 168.2540 },
    { id: "luminote.xmassong05", seconds: 184.9235 },
    { id: "luminote.xmassong06", seconds: 84.6435 },
    { id: "luminote.xmassong07", seconds: 158.7110 },
    { id: "luminote.xmassong08", seconds: 148.7980 },
    { id: "luminote.xmassong09", seconds: 163.5835 },
    { id: "luminote.xmassong10", seconds: 148.8235 }
];

const TICKS_PER_SECOND = 20;
const SAFETY_GAP_TICKS = 10;
const LUMINOTE_INSTALLED_TAG = "luminote_installed";
const LUMINOTE_DISABLED_TAG = "luminote_music_off";
const LUMINOTE_VOLUME_TAG_PREFIX = "luminote_volume_";
const DEFAULT_MUSIC_VOLUME = 50;

const SONG_TICKS = SONGS.map(song =>
    Math.ceil(song.seconds * TICKS_PER_SECOND) + SAFETY_GAP_TICKS
);
const CYCLE_TICKS = SONG_TICKS.reduce((sum, ticks) => sum + ticks, 0);

let isPlaying = false;
const activeSoundInstances = new Map();
let pendingBoundary = false;
let currentSongIndex = -1;
let nextBoundaryTimer = undefined;

function isMusicEnabled(player) {
    try {
        return !player.hasTag(LUMINOTE_DISABLED_TAG);
    } catch (error) {
        return true;
    }
}

function getMusicVolume(player) {
    try {
        const volumeTag = player.getTags().find(tag =>
            tag.startsWith(LUMINOTE_VOLUME_TAG_PREFIX)
        );
        if (!volumeTag) return DEFAULT_MUSIC_VOLUME;

        const value = Number(volumeTag.slice(LUMINOTE_VOLUME_TAG_PREFIX.length));
        if (!Number.isFinite(value)) return DEFAULT_MUSIC_VOLUME;
        return Math.max(0, Math.min(100, Math.round(value / 10) * 10));
    } catch {
        return DEFAULT_MUSIC_VOLUME;
    }
}

function setMusicVolume(player, value) {
    const volume = Math.max(0, Math.min(100, Math.round(Number(value) / 10) * 10));
    try {
        for (const tag of player.getTags()) {
            if (tag.startsWith(LUMINOTE_VOLUME_TAG_PREFIX)) {
                player.removeTag(tag);
            }
        }
        player.addTag(`${LUMINOTE_VOLUME_TAG_PREFIX}${volume}`);
        return volume;
    } catch (error) {
        console.warn(`[Luminote] ${player.name} の音量設定保存に失敗: ${error}`);
        throw error;
    }
}

function markLuminoteInstalled(player) {
    try {
        if (!player.hasTag(LUMINOTE_INSTALLED_TAG)) {
            player.addTag(LUMINOTE_INSTALLED_TAG);
        }
    } catch (error) {
        console.warn(`[Luminote] インストールタグ設定失敗: ${error}`);
    }
}

function playForEnabledPlayers(songIndex) {
    const song = SONGS[songIndex];
    let played = 0;
    let skipped = 0;

    for (const player of world.getAllPlayers()) {
        if (!isMusicEnabled(player)) {
            skipped++;
            continue;
        }

        const volume = getMusicVolume(player);
        if (volume <= 0) {
            skipped++;
            continue;
        }

        try {
            const soundInstance = player.playSound(song.id, { volume: volume / 100 });
            if (soundInstance && typeof soundInstance.stop === "function") {
                activeSoundInstances.set(player.id, soundInstance);
            }
            played++;
        } catch (error) {
            console.warn(`[Luminote Xmas BGM] ${player.name} への再生に失敗: ${error}`);
        }
    }

    console.warn(`[Luminote Xmas BGM] ${song.id} を再生開始（再生 ${played} 人 / OFF・音量0 ${skipped} 人）`);
}

function stopCurrentSongForPlayer(player) {
    const soundInstance = activeSoundInstances.get(player.id);
    if (!soundInstance) return;

    try {
        soundInstance.stop();
    } catch (error) {
        console.warn(`[Luminote Xmas BGM] ${player.name} の音楽停止に失敗: ${error}`);
    } finally {
        activeSoundInstances.delete(player.id);
    }
}

function enforcePlayerMusicSettings() {
    if (currentSongIndex < 0 || !isPlaying) return;

    const soundId = SONGS[currentSongIndex].id;
    for (const player of world.getAllPlayers()) {
        if (isMusicEnabled(player) && getMusicVolume(player) > 0) continue;

        stopCurrentSongForPlayer(player);
    }
}

function stopSongForAllPlayers(songIndex) {
    if (songIndex < 0 || songIndex >= SONGS.length) return;

    for (const player of world.getAllPlayers()) {
        stopCurrentSongForPlayer(player);
    }
    activeSoundInstances.clear();
}

function openVolumeMenu(player) {
    new ModalFormData()
        .title("Luminote 音量設定")
        .slider("音量（0～100%）\n変更は次の曲から反映されます。", 0, 100, { valueStep: 10, defaultValue: getMusicVolume(player) })
        .show(player)
        .then(response => {
            if (response.canceled) {
                openMusicMenu(player);
                return;
            }

            try {
                const volume = setMusicVolume(player, response.formValues?.[0] ?? DEFAULT_MUSIC_VOLUME);
                if (volume === 0) stopCurrentSongForPlayer(player);
                player.sendMessage(volume === 0
                    ? "§a[Luminote] 音量を0%にしました。現在の曲も停止しました。"
                    : `§a[Luminote] 音量を${volume}%に設定しました。次の曲から反映されます。`);
            } catch {
                player.sendMessage("§c[Luminote] 音量設定を保存できませんでした。");
            }
            openMusicMenu(player);
        })
        .catch(error => {
            console.warn(`[Luminote] 音量設定を開けませんでした: ${error}`);
        });
}

function openMusicMenu(player) {
    const enabled = isMusicEnabled(player);
    const status = enabled ? "§aON" : "§cOFF";
    const action = enabled ? "音楽をOFFにする" : "音楽をONにする";
    const volume = getMusicVolume(player);

    new ActionFormData()
        .title("Luminote 音楽設定")
        .body(`現在の設定：${status}\n音量：${volume}%\n\n音楽をOFFにすると、再生中の曲もすぐに停止します。\nON/OFFと音量の変更はプレイヤーごとに保存されます。`)
        .button(action)
        .button("音量を変更する")
        .show(player)
        .then(response => {
            if (response.canceled) return;

            if (response.selection === 1) {
                openVolumeMenu(player);
                return;
            }
            if (response.selection !== 0) return;

            const nextEnabled = !enabled;

            try {
                if (!nextEnabled) {
                    player.addTag(LUMINOTE_DISABLED_TAG);
                    stopCurrentSongForPlayer(player);
                    player.sendMessage("§e[Luminote] 音楽をOFFにしました。");
                } else {
                    player.removeTag(LUMINOTE_DISABLED_TAG);
                    player.sendMessage("§a[Luminote] 音楽をONにしました。次の曲から再生されます。");
                }
            } catch (error) {
                player.sendMessage("§c[Luminote] 設定を保存できませんでした。");
                console.warn(`[Luminote] ${player.name} の設定保存に失敗: ${error}`);
            }
            openMusicMenu(player);
        })
        .catch(error => {
            console.warn(`[Luminote] 設定メニューを開けませんでした: ${error}`);
        });
}

function startSong(songIndex) {
    const now = Date.now();

    if (now >= END_TIME) {
        isPlaying = false;
        pendingBoundary = false;
        currentSongIndex = -1;
        console.warn("[Luminote Xmas BGM] イベント期間終了。新しい曲は再生しません。");
        return;
    }

    isPlaying = true;
    pendingBoundary = false;
    currentSongIndex = songIndex;

    playForEnabledPlayers(songIndex);

    const durationTicks = SONG_TICKS[songIndex];

    system.runTimeout(() => {
        // 曲の再生時間が終わったら、次の曲へ進む前に必ず停止する
        stopSongForAllPlayers(songIndex);
        isPlaying = false;

        if (Date.now() >= END_TIME) {
            currentSongIndex = -1;
            console.warn("[Luminote Xmas BGM] 最後の曲が終了し、再生を停止しました。");
            return;
        }

        const nextIndex = (songIndex + 1) % SONGS.length;
        startSong(nextIndex);
    }, durationTicks);
}

function findCurrentPosition(elapsedTicks) {
    const cyclePosition = elapsedTicks % CYCLE_TICKS;
    let cursor = 0;

    for (let i = 0; i < SONGS.length; i++) {
        const end = cursor + SONG_TICKS[i];
        if (cyclePosition < end) {
            return {
                index: i,
                offsetTicks: cyclePosition - cursor,
                remainingTicks: end - cyclePosition
            };
        }
        cursor = end;
    }

    return { index: 0, offsetTicks: 0, remainingTicks: SONG_TICKS[0] };
}

function syncSchedule() {
    const now = Date.now();

    if (now < START_TIME) return;
    if (now >= END_TIME) return;
    if (isPlaying || pendingBoundary) return;

    const elapsedTicks = Math.max(
        0,
        Math.floor((now - START_TIME) / 50)
    );

    const position = findCurrentPosition(elapsedTicks);

    if (position.offsetTicks <= TICKS_PER_SECOND) {
        startSong(position.index);
        return;
    }

    pendingBoundary = true;
    const waitTicks = Math.max(1, position.remainingTicks);

    nextBoundaryTimer = system.runTimeout(() => {
        pendingBoundary = false;
        nextBoundaryTimer = undefined;

        if (Date.now() >= END_TIME) return;

        startSong((position.index + 1) % SONGS.length);
    }, waitTicks);
}

system.run(() => {
    for (const player of world.getAllPlayers()) {
        markLuminoteInstalled(player);
    }
});

world.afterEvents.playerSpawn.subscribe(event => {
    system.run(() => markLuminoteInstalled(event.player));
});

system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        markLuminoteInstalled(player);
    }
}, 20);

system.runInterval(syncSchedule, 20);
system.runInterval(enforcePlayerMusicSettings, 2);
system.runTimeout(syncSchedule, 1);

const jstNow = new Date(Date.now() + JST_OFFSET_MS);
console.warn(
    `[Luminote Xmas BGM] BP起動。JST: ${jstNow.getUTCFullYear()}-${String(jstNow.getUTCMonth()+1).padStart(2,"0")}-${String(jstNow.getUTCDate()).padStart(2,"0")} ` +
    `${String(jstNow.getUTCHours()).padStart(2,"0")}:${String(jstNow.getUTCMinutes()).padStart(2,"0")}`
);
