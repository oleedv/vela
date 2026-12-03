#if os(iOS)
import Foundation
import GameController

/// Controllers enter the same RetroPad port as the browser's first local gamepad.
final class GamePadInput {
    private let emit: ([String: Any]) -> Void
    private var profile: GCExtendedGamepad?
    private var previous: GCExtendedGamepadValueChangedHandler?
    private var observers: [NSObjectProtocol] = []
    private var values = [Int](repeating: 0, count: 24)
    private var menuPressed = false

    init(emit: @escaping ([String: Any]) -> Void) {
        self.emit = emit
        let center = NotificationCenter.default
        observers = [Notification.Name.GCControllerDidConnect, .GCControllerDidDisconnect].map { name in
            center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.select() }
        }
        select()
    }

    private func select() {
        let next = GCController.controllers().compactMap(\.extendedGamepad).first
        if next === profile { return }
        restore()
        guard let next else { return }
        profile = next
        previous = next.valueChangedHandler
        next.valueChangedHandler = { [weak self, weak next] _, _ in
            DispatchQueue.main.async {
                if let self, let next, self.profile === next { self.update(next) }
            }
        }
    }

    private func restore() {
        profile?.valueChangedHandler = previous
        profile = nil
        previous = nil
        menuPressed = false
        for index in values.indices { send(index, 0) }
    }

    private func send(_ index: Int, _ value: Int) {
        guard values[index] != value else { return }
        values[index] = value
        emit(["type": "retropad", "slot": 1, "index": index, "value": value])
    }

    private func update(_ controller: GCExtendedGamepad) {
        let digital: [GCControllerButtonInput?] = [
            controller.buttonA, controller.buttonX, controller.buttonOptions, controller.buttonMenu,
            controller.dpad.up, controller.dpad.down, controller.dpad.left, controller.dpad.right,
            controller.buttonB, controller.buttonY, controller.leftShoulder, controller.rightShoulder,
            controller.leftTrigger, controller.rightTrigger, controller.leftThumbstickButton, controller.rightThumbstickButton,
        ]
        for (index, button) in digital.enumerated() { send(index, button?.isPressed == true ? 1 : 0) }
        let axes = [controller.leftThumbstick.xAxis.value, -controller.leftThumbstick.yAxis.value,
                    controller.rightThumbstick.xAxis.value, -controller.rightThumbstick.yAxis.value]
        for (axis, strength) in axes.enumerated() {
            let value = abs(strength) >= 0.18 ? Int((min(1, max(-1, strength)) * 32_767).rounded()) : 0
            send(16 + axis * 2, max(0, value))
            send(17 + axis * 2, max(0, -value))
        }
        let pressed = controller.buttonHome?.isPressed == true
        if pressed && !menuPressed { emit(["type": "menu"]) }
        menuPressed = pressed
    }

    func close() {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        restore()
    }
}
#endif
