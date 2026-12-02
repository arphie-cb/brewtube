import { describe, expect, it } from "vitest";
import { parseDurationSeconds, parseVideoSize, thumbnailArgs } from "./recordingMedia";

describe("parseDurationSeconds", () => {
	it("reads the duration from ffmpeg's input listing", () => {
		const listing =
			"Input #0, mov,mp4, from 'take.mp4':\n  Duration: 00:02:22.15, start: 0.000000, bitrate: 900 kb/s";
		expect(parseDurationSeconds(listing)).toBeCloseTo(142.15);
		expect(parseDurationSeconds("  Duration: 01:00:00.00, start")).toBe(3600);
	});

	it("gives null when ffmpeg names none", () => {
		expect(parseDurationSeconds("  Duration: N/A, bitrate: N/A")).toBeNull();
		expect(parseDurationSeconds("take.mp4: No such file or directory")).toBeNull();
	});
});

describe("thumbnailArgs", () => {
	it("takes a frame a second in, or halfway through a shorter video", () => {
		const at = (duration: number | null) => {
			const args = thumbnailArgs("/v.mp4", duration, "/t.jpg");
			return args[args.indexOf("-ss") + 1];
		};
		expect(at(142)).toBe("1.000");
		expect(at(0.5)).toBe("0.250");
		expect(at(null)).toBe("0.000");
		expect(thumbnailArgs("/v.mp4", 10, "/t.jpg").at(-1)).toBe("/t.jpg");
	});
});

describe("parseVideoSize", () => {
	it("reads the first video stream's picture size, not the audio's or a bitrate", () => {
		const listing = [
			"  Duration: 00:00:05.00, start: 0.000000, bitrate: 2500 kb/s",
			"  Stream #0:0[0x1](und): Audio: aac (LC), 48000 Hz, stereo, fltp, 128 kb/s",
			"  Stream #0:1[0x2](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 2361 kb/s, 30 fps",
		].join("\n");
		expect(parseVideoSize(listing)).toEqual({ width: 1920, height: 1080 });
		expect(parseVideoSize("  Stream #0:0: Audio: aac, 48000 Hz")).toBeNull();
	});
});
