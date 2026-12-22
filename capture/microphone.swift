// Carries audio from an input device to the recorder: raw mono 32-bit float samples on standard
// output, and nothing else. It computes no levels and writes no files (ADR-0001).
// That the stream holds samples only, at a rate stated on both sides, is a proposal still open in ADR-0001.
//
// Build on a Mac with the Xcode Command Line Tools:
//   swiftc -O capture/microphone.swift -o capture/microphone

import AVFoundation
import CoreAudio
import Foundation

let usage = "Usage: microphone --rate HZ [--device NAME] | node src/record-cli.js ...\n       microphone --list"
/// No audio for this long means the device has stopped without saying so.
let stallSeconds = 10

func say(_ text: String) {
    FileHandle.standardError.write(Data((text + "\n").utf8))
}

func fail(_ text: String, code: Int32 = 1) -> Never {
    say(text)
    exit(code)
}

// MARK: Input devices

struct InputDevice {
    let id: AudioDeviceID
    let name: String
}

func address(_ selector: AudioObjectPropertySelector,
             _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

func inputDevices() -> [InputDevice] {
    let system = AudioObjectID(kAudioObjectSystemObject)
    var devices = address(kAudioHardwarePropertyDevices)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(system, &devices, 0, nil, &size) == noErr else { return [] }
    var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(system, &devices, 0, nil, &size, &ids) == noErr else { return [] }
    return ids.compactMap { id in
        var streams = address(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput)
        var streamSize: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(id, &streams, 0, nil, &streamSize) == noErr, streamSize > 0 else { return nil }
        var nameAddress = address(kAudioObjectPropertyName)
        var name: Unmanaged<CFString>?
        var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(id, &nameAddress, 0, nil, &nameSize, &name) == noErr,
              let name = name?.takeRetainedValue() else { return nil }
        return InputDevice(id: id, name: name as String)
    }
}

func deviceList(_ devices: [InputDevice]) -> String {
    devices.isEmpty ? "No input devices found." : "Input devices:\n" + devices.map { "  \($0.name)" }.joined(separator: "\n")
}

// MARK: Permission

func requirePermission() {
    if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
        let answered = DispatchSemaphore(value: 0)
        AVCaptureDevice.requestAccess(for: .audio) { _ in answered.signal() }
        answered.wait()
    }
    guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
        fail("macOS has not allowed the microphone. Allow it in System Settings > Privacy & Security > Microphone.")
    }
}

// MARK: Capture

final class Capture {
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private var arrived = false
    private var watchers: [Any] = []

    func start(rate: Double, device: InputDevice?) throws {
        let input = engine.inputNode
        // Voice processing changes levels, so keep it off.
        try input.setVoiceProcessingEnabled(false)
        if var id = device?.id {
            guard let unit = input.audioUnit,
                  AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0,
                                       &id, UInt32(MemoryLayout<AudioDeviceID>.size)) == noErr else {
                fail("The input device could not be selected.")
            }
        }
        let format = input.inputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { fail("There is no usable input device.") }
        // No resampling here: it would alter peaks and could hide clipping from the recorder.
        guard format.sampleRate == rate else {
            fail("The input runs at \(Int(format.sampleRate)) Hz. Give --rate \(Int(format.sampleRate)) here and to the recorder.")
        }
        input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(rate / 10), format: format) { [self] buffer, _ in
            // Only the first channel: averaging channels could hide clipping in one of them.
            guard let samples = buffer.floatChannelData?[0] else { fail("The input does not give float samples.") }
            send(samples, count: Int(buffer.frameLength), stride: buffer.stride)
            lock.lock()
            arrived = true
            lock.unlock()
        }
        engine.prepare()
        try engine.start()

        // The input changed or disappeared; the levels would no longer be comparable.
        watchers.append(NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { _ in
            fail("The input device changed or was disconnected.")
        })
        let timer = DispatchSource.makeTimerSource()
        timer.schedule(deadline: .now() + .seconds(stallSeconds), repeating: .seconds(stallSeconds))
        timer.setEventHandler { [self] in
            lock.lock()
            let working = arrived
            arrived = false
            lock.unlock()
            if !working { fail("No audio has come from the input device for \(stallSeconds) seconds.") }
        }
        timer.resume()
        watchers.append(timer)
    }

    private func send(_ samples: UnsafePointer<Float>, count: Int, stride: Int) {
        let mono = stride == 1 ? Array(UnsafeBufferPointer(start: samples, count: count))
            : (0..<count).map { samples[$0 * stride] }
        mono.withUnsafeBytes { bytes in
            var sent = 0
            while sent < bytes.count {
                let written = write(STDOUT_FILENO, bytes.baseAddress! + sent, bytes.count - sent)
                if written > 0 {
                    sent += written
                } else if errno != EINTR {
                    fail("The recorder is no longer reading the audio.")
                }
            }
        }
    }
}

// MARK: Command line

var rateGiven: Double?
var deviceName: String?
var arguments = CommandLine.arguments.dropFirst()
if arguments == ["--list"] {
    print(deviceList(inputDevices()))
    exit(0)
}
while let option = arguments.popFirst() {
    guard let value = arguments.popFirst() else { fail(usage, code: 2) }
    switch option {
    case "--rate": rateGiven = Double(value)
    case "--device": deviceName = value
    default: fail(usage, code: 2)
    }
}
guard let rate = rateGiven, rate > 0 else { fail(usage, code: 2) }

// Audio must never reach a file, so only a pipe is accepted.
var output = stat()
guard fstat(STDOUT_FILENO, &output) == 0, output.st_mode & S_IFMT == S_IFIFO else {
    fail("The audio can only go to the recorder through a pipe.\n" + usage, code: 2)
}
// Report a recorder that has gone away instead of dying without a word.
signal(SIGPIPE, SIG_IGN)

requirePermission()
var device: InputDevice?
if let deviceName {
    let devices = inputDevices()
    device = devices.first { $0.name == deviceName }
    if device == nil { fail("There is no input device called \"\(deviceName)\".\n" + deviceList(devices)) }
}
let capture = Capture()
do {
    try capture.start(rate: rate, device: device)
} catch {
    fail("The microphone could not be started: \(error.localizedDescription)")
}
dispatchMain()
