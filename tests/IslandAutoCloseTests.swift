import Foundation

@main
enum IslandAutoCloseTests {
    @MainActor
    static func main() async throws {
        // A configured 2-second delay replaces the default 15 seconds.
        let configured = openedMachine(delay: 2)
        let start = DispatchTime.now().uptimeNanoseconds
        configured.mouseLeft()
        try await waitForCompact(configured)
        let elapsed = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000_000
        precondition(elapsed >= 1.9 && elapsed < 5)
        print(String(format: "Configured 2-second close: %.3f s", elapsed))

        let hoverOpened = IslandStateMachine()
        hoverOpened.openOnHover = true
        hoverOpened.mouseEntered()
        precondition(hoverOpened.state == .home)
        hoverOpened.mouseLeft()
        precondition(hoverOpened.state == .petit)
        hoverOpened.mouseEntered()
        precondition(hoverOpened.state == .home)

        // Editing the setting during a pending countdown must replace its timer.
        let edited = openedMachine(delay: 15)
        edited.mouseLeft()
        edited.homeToPetitDelay = 0.05
        try await waitForCompact(edited, )

        // Increasing the delay must also cancel the previous, shorter timer.
        // (Margins sized for a slow CI runner: the check runs long after the
        // old 0.05 s timer would have fired and long before the new 3 s one.)
        let extended = openedMachine(delay: 0.05)
        extended.mouseLeft()
        extended.homeToPetitDelay = 3
        try await Task.sleep(for: .milliseconds(600))
        precondition(extended.state == .home)
        extended.homeToPetitDelay = 0.05
        try await waitForCompact(extended)

        // Returning to the island cancels the countdown; leaving starts it again.
        let hovered = openedMachine(delay: 0.05)
        hovered.mouseLeft()
        hovered.mouseEntered()
        try await Task.sleep(for: .milliseconds(100))
        precondition(hovered.state == .home)
        hovered.mouseLeft()
        try await waitForCompact(hovered, )

        // A setting edit while hovering must not start a countdown.
        let hoveredEdit = openedMachine(delay: 15)
        hoveredEdit.homeToPetitDelay = 0.05
        try await Task.sleep(for: .milliseconds(100))
        precondition(hoveredEdit.state == .home)
        hoveredEdit.mouseLeft()
        try await waitForCompact(hoveredEdit, )

        // Greeting timing is independent from the normal auto-close preference.
        let greeting = IslandStateMachine()
        greeting.greetAutoCollapseDelay = 1.5
        greeting.launch()
        greeting.greetComplete()
        greeting.homeToPetitDelay = 0.01
        try await Task.sleep(for: .milliseconds(400))
        precondition(greeting.state == .coucou)
        try await waitForCompact(greeting)

        // An unanswered approval holds the island open even after a delay edit.
        let heldOpen = openedMachine(delay: 0.05)
        var approvalPending = true
        heldOpen.isHeldOpen = { approvalPending }
        heldOpen.mouseLeft()
        heldOpen.homeToPetitDelay = 0.01
        try await Task.sleep(for: .milliseconds(100))
        precondition(heldOpen.state == .home)
        approvalPending = false
        heldOpen.mouseLeft()
        try await waitForCompact(heldOpen, )

        // An approval arriving during a countdown also blocks its replacement timer.
        let heldCountdown = openedMachine(delay: 0.2)
        var newApprovalPending = false
        heldCountdown.isHeldOpen = { newApprovalPending }
        heldCountdown.mouseLeft()
        newApprovalPending = true
        heldCountdown.homeToPetitDelay = 0.01
        try await Task.sleep(for: .milliseconds(100))
        precondition(heldCountdown.state == .home)
        newApprovalPending = false
        heldCountdown.mouseLeft()
        try await waitForCompact(heldCountdown, )

        // A configured petitToHiddenDelay hides the compact island after mouse leaves.
        let compactMachine = IslandStateMachine()
        compactMachine.petitToHiddenDelay = 0.05
        compactMachine.mouseEntered()
        precondition(compactMachine.state == .petit)
        compactMachine.mouseLeft()
        try await waitForHidden(compactMachine)

        // Editing petitToHiddenDelay during a pending countdown replaces its timer.
        let editedPetit = IslandStateMachine()
        editedPetit.petitToHiddenDelay = 15
        editedPetit.mouseEntered()
        editedPetit.mouseLeft()
        editedPetit.petitToHiddenDelay = 0.05
        try await waitForHidden(editedPetit)

        // Increasing petitToHiddenDelay cancels previous shorter timer.
        let extendedPetit = IslandStateMachine()
        extendedPetit.petitToHiddenDelay = 0.05
        extendedPetit.mouseEntered()
        extendedPetit.mouseLeft()
        extendedPetit.petitToHiddenDelay = 3
        try await Task.sleep(for: .milliseconds(600))
        precondition(extendedPetit.state == .petit)
        extendedPetit.petitToHiddenDelay = 0.05
        try await waitForHidden(extendedPetit)

        // Returning to the compact island cancels the hide countdown; leaving starts it again.
        let hoveredPetit = IslandStateMachine()
        hoveredPetit.petitToHiddenDelay = 0.05
        hoveredPetit.mouseEntered()
        hoveredPetit.mouseLeft()
        hoveredPetit.mouseEntered()
        try await Task.sleep(for: .milliseconds(100))
        precondition(hoveredPetit.state == .petit)
        hoveredPetit.mouseLeft()
        try await waitForHidden(hoveredPetit)

        // An alert that opens the island (a finished session) folds after the configured
        // delay even when the pointer never comes near the notch (#1250).
        let alerted = IslandStateMachine()
        alerted.homeToPetitDelay = 0.05
        alerted.openedExternally(autoClose: true)
        precondition(alerted.state == .home)
        try await waitForCompact(alerted)

        // An approval waiting for an answer keeps an alert-opened island open.
        let alertedHeld = IslandStateMachine()
        alertedHeld.homeToPetitDelay = 0.05
        alertedHeld.isHeldOpen = { true }
        alertedHeld.openedExternally(autoClose: true)
        try await Task.sleep(for: .milliseconds(200))
        precondition(alertedHeld.state == .home)

        // Opened by a shortcut or a card being filled in (no autoClose): stays open
        // until the pointer leaves, as before.
        let openedByShortcut = IslandStateMachine()
        openedByShortcut.homeToPetitDelay = 0.05
        openedByShortcut.openedExternally()
        try await Task.sleep(for: .milliseconds(200))
        precondition(openedByShortcut.state == .home)

        print("Island auto-close: 16 cases passed")
    }

    @MainActor
    private static func openedMachine(delay: TimeInterval) -> IslandStateMachine {
        let machine = IslandStateMachine()
        machine.homeToPetitDelay = delay
        machine.mouseEntered()
        machine.click()
        precondition(machine.state == .home)
        return machine
    }

    @MainActor
    private static func waitForCompact(_ machine: IslandStateMachine,
                                       timeout: TimeInterval = 5) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while machine.state != .petit && Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        precondition(machine.state == .petit, "Auto-close did not fire within \(timeout) seconds")
    }

    @MainActor
    private static func waitForHidden(_ machine: IslandStateMachine,
                                      timeout: TimeInterval = 5) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while machine.state != .hidden && Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        precondition(machine.state == .hidden, "Petit to hidden did not fire within \(timeout) seconds")
    }
}
