import XCTest

@MainActor
final class KantoUITests: XCTestCase {
    private func capture(_ title: String) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = title
        image.lifetime = .keepAlways
        add(image)
    }

    func testConnectionForm() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-workspaceAddress", "", "-rememberSession", "NO"]
        app.launch()
        let connect = app.buttons["Connect"]
        XCTAssertTrue(connect.waitForExistence(timeout: 12))
        XCTAssertFalse(connect.isEnabled)
        XCTAssertTrue(app.textFields["workspace-address"].exists)
        capture("Connect")
    }

    // Only the disposable workspace created by tests/ios/simulator.mjs receives this test login.
    func testWorkspace() async throws {
        continueAfterFailure = false
        guard let port = ProcessInfo.processInfo.environment["KANO_FIXTURE_PORT"].flatMap(UInt16.init) else {
            throw XCTSkip("Use npm run test:ios:simulator for the isolated workspace test.")
        }
        let app = XCUIApplication()
        app.launch()
        let address = app.textFields["workspace-address"]
        XCTAssertTrue(address.waitForExistence(timeout: 12))
        address.tap()
        address.typeText("https://127.0.0.1:\(port)\n")
        let password = app.secureTextFields.firstMatch
        XCTAssertTrue(password.waitForExistence(timeout: 20))
        let code = try XCTUnwrap(ProcessInfo.processInfo.environment["KANO_FIXTURE_CODE"])
        let newPassphrase = "recovered test workspace"
        app.buttons["Forgot passphrase?"].tap()
        XCTAssertTrue(app.buttons["Email me a code"].waitForExistence(timeout: 5))
        app.buttons["I already have a code"].tap()
        let codeField = app.textFields["8-digit code"]
        XCTAssertTrue(codeField.waitForExistence(timeout: 5))
        codeField.tap()
        codeField.typeText(code)
        for label in ["New passphrase", "Confirm new passphrase"] {
            let field = app.secureTextFields[label]
            field.tap()
            field.typeText(newPassphrase)
        }
        app.buttons["Reset passphrase"].tap()
        XCTAssertTrue(app.staticTexts["Passphrase changed"].waitForExistence(timeout: 6))
        app.buttons["Back to sign in"].tap()
        XCTAssertTrue(app.buttons["Sign in with passphrase"].waitForExistence(timeout: 5))
        password.tap()
        password.typeText(newPassphrase)
        app.buttons["Sign in with passphrase"].tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons["Allow"]
        XCTAssertTrue(allow.waitForExistence(timeout: 15), "Signing in should ask to send notifications.")
        allow.tap()

        let sidebar = app.buttons["Agents and conversations"]
        // The drawer enters the accessibility tree when the slide finishes and it accepts taps.
        let drawer = app.descendants(matching: .any)["conversation-drawer"].firstMatch
        func openSidebar(file: StaticString = #filePath, line: UInt = #line) {
            XCTAssertTrue(sidebar.wait(for: \.isHittable, toEqual: true, timeout: 5), file: file, line: line)
            sidebar.tap()
            XCTAssertTrue(drawer.waitForExistence(timeout: 5), "The sidebar button should open the drawer.", file: file, line: line)
            XCTAssertFalse(sidebar.exists, "The covered header should leave the accessibility tree.", file: file, line: line)
        }
        XCTAssertTrue(sidebar.waitForExistence(timeout: 12))
        let composer = app.descendants(matching: .any)["composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["What should we cover at the design review?"].waitForExistence(timeout: 5))
        capture("Conversation")
        let latest = app.buttons["Latest message"]
        XCTAssertFalse(latest.exists)
        app.swipeDown()
        XCTAssertTrue(latest.waitForExistence(timeout: 4))
        XCTAssertFalse(drawer.exists)
        latest.tap()
        XCTAssertTrue(latest.waitForNonExistence(timeout: 5))

        // The composer rests just above the home indicator, before and after the drawer covers it.
        let resting = composer.frame.maxY
        for pass in 1...3 {
            openSidebar()
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.46)).tap()
            XCTAssertTrue(sidebar.wait(for: \.isHittable, toEqual: true, timeout: 5))
            try await Task.sleep(for: .milliseconds(600))
            if pass == 1 { capture("Drawer closed") }
            XCTAssertEqual(composer.frame.maxY, resting, accuracy: 1, "Closing the drawer must not move the composer (pass \(pass)).")
        }

        composer.tap()
        composer.typeText("Draft for Kanto")
        XCTAssertFalse(latest.exists, "Opening the keyboard must keep the latest reply in view.")
        let keyboard = app.keyboards.firstMatch
        if keyboard.exists { XCTAssertLessThanOrEqual(composer.frame.maxY, keyboard.frame.minY) }
        capture("Keyboard")

        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.46))
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.66, dy: 0.46))
        edge.press(forDuration: 0.08, thenDragTo: middle)
        XCTAssertTrue(drawer.waitForExistence(timeout: 5), "An edge drag should reveal the drawer.")
        let regular = app.buttons["MOSS"].firstMatch
        XCTAssertTrue(regular.waitForExistence(timeout: 5))
        let row = regular.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
        row.press(forDuration: 0.08, thenDragTo: row.withOffset(CGVector(dx: -215, dy: 0)))
        XCTAssertTrue(drawer.waitForNonExistence(timeout: 5), "A left swipe should close the drawer.")
        XCTAssertEqual(composer.value as? String, "Draft for Kanto", "Closing the drawer must not select the row under the swipe.")
        XCTAssertTrue(app.buttons["Open Kanto workspace"].exists)
        openSidebar()
        XCTAssertTrue(app.buttons["Goals"].exists)
        let pinned = app.buttons["SCOUT"].firstMatch
        XCTAssertTrue(regular.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(regular.frame.minY, pinned.frame.maxY, "Unpinned rows must start below the pinned grid.")
        capture("Sidebar")
        app.buttons["New agent"].tap()
        let chef = app.buttons["Chef"]
        XCTAssertTrue(chef.waitForExistence(timeout: 10), "New agent should start with the specialists.")
        capture("Specialists")
        chef.tap()
        app.buttons["Fitness coach"].tap()
        capture("Specialists chosen")
        app.buttons["Continue with 2 specialists"].tap()
        XCTAssertTrue(app.textFields["Name"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["Role"].value as? String, "Chef, Fitness coach")
        capture("New agent")
        app.buttons["Change specialists"].tap()
        XCTAssertTrue(chef.waitForExistence(timeout: 5))
        app.buttons["Close new agent"].tap()
        XCTAssertTrue(app.textFields["Name"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(drawer.waitForExistence(timeout: 5))
        app.buttons["SCOUT"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["This is your Main chat with Scout"].waitForExistence(timeout: 5))
        capture("Scout")
        composer.tap()
        composer.typeText("Hello from my phone")
        let send = app.buttons["Send message"]
        XCTAssertTrue(send.isEnabled)
        XCTAssertTrue(app.buttons["Add to prompt queue"].exists)
        XCTAssertTrue(app.buttons["Dictate a message"].exists)
        send.tap()
        let reply = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Echo:' AND label CONTAINS 'Hello from my phone'")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 45))
        if keyboard.exists { XCTAssertLessThanOrEqual(reply.frame.maxY, keyboard.frame.minY) }
        capture("Reply")

        let mic = app.buttons["Dictate a message"], cancel = app.buttons["Cancel dictation"]
        mic.tap()
        let allowMicrophone = springboard.alerts.buttons["Allow"].firstMatch
        if allowMicrophone.waitForExistence(timeout: 5) { allowMicrophone.tap() }
        if !cancel.waitForExistence(timeout: 5) { mic.tap() }
        XCTAssertTrue(cancel.waitForExistence(timeout: 5), "A tap should keep recording with the three choices showing.")
        // The simulator may never be given a microphone; Send and Edit then stay dimmed, and cancelling must still work.
        XCTAssertTrue(app.buttons["Send dictation"].exists)
        XCTAssertTrue(app.buttons["Edit before sending"].exists)
        Thread.sleep(forTimeInterval: 2)
        capture("Dictation")
        let target = cancel.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let targetPoint = target.screenPoint
        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 5))
        XCTAssertTrue(mic.waitForExistence(timeout: 5))
        let start = mic.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let from = start.screenPoint
        start.press(forDuration: 1.5, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 60)))
        XCTAssertTrue(cancel.waitForExistence(timeout: 5), "Letting go away from the choices should keep recording.")
        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 5))
        start.press(forDuration: 1.5, thenDragTo: start.withOffset(CGVector(dx: targetPoint.x - from.x, dy: targetPoint.y - from.y)))
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 5), "Holding and sliding onto cancel should stop recording.")
        XCTAssertTrue(mic.waitForExistence(timeout: 5))

        app.terminate()
        app.launch()
        XCTAssertTrue(reply.waitForExistence(timeout: 15), "The saved session and last conversation should reopen.")

        for (name, control) in [("Goals", "New goal"), ("Feed", "Personalise"), ("Routines", "New routine"),
                                ("Experiments", "New experiment"), ("Brain", "Overview")] {
            openSidebar()
            app.buttons[name].firstMatch.tap()
            let action = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", control)).firstMatch
            guard action.waitForExistence(timeout: 15) else {
                capture(name + " failure")
                XCTFail("The \(name) destination didn't display \(control)")
                return
            }
            XCTAssertFalse(app.webViews.firstMatch.exists, "\(name) must render natively, not in a web view.")
            XCTAssertTrue(sidebar.isHittable, "Rooms must leave the drawer button visible")
            if name == "Routines" {
                XCTAssertTrue(action.isHittable)
                XCTAssertLessThanOrEqual(action.frame.maxX, app.frame.maxX)
            }
            if name == "Goals" {
                action.tap()
                let cancel = app.buttons["Cancel"].firstMatch
                XCTAssertTrue(cancel.waitForExistence(timeout: 5))
                XCTAssertFalse(app.webViews.firstMatch.exists, "New goal editor must open natively.")
                capture("New goal")
                cancel.tap()
                XCTAssertTrue(cancel.waitForNonExistence(timeout: 5))
            }
            capture(name)
        }
        for name in ["Settings for Alex", "Connected apps"] {
            openSidebar()
            app.buttons[name].tap()
            let search = app.textFields["Search settings"].firstMatch
            XCTAssertTrue(search.waitForExistence(timeout: 12))
            XCTAssertFalse(app.webViews.firstMatch.exists, "\(name) must open natively, not in a web sheet.")
            if name == "Settings for Alex" {
                for section in ["Account & Alerts", "Models & AI", "Connections & Browser", "Autonomy & Usage", "Advanced"] {
                    XCTAssertTrue(app.buttons[section].firstMatch.isHittable, "\(section) should be reachable without swiping")
                }
                app.buttons["Models & AI"].firstMatch.tap()
                XCTAssertTrue(app.buttons["Model Providers & Auto"].firstMatch.waitForExistence(timeout: 6))
                capture("Model providers")
                app.buttons["Account & Alerts"].firstMatch.tap()
                XCTAssertTrue(app.staticTexts["Appearance"].firstMatch.waitForExistence(timeout: 6))
            }
            capture(name)
            app.buttons["Close workspace page"].tap()
            XCTAssertTrue(search.waitForNonExistence(timeout: 5))
        }
        openSidebar()
        app.buttons["SCOUT"].firstMatch.tap()
        XCTAssertTrue(reply.waitForExistence(timeout: 8))
        app.buttons["Chat options"].tap()
        let agentSettings = app.buttons["Agent settings"].firstMatch
        XCTAssertTrue(agentSettings.waitForExistence(timeout: 5))
        agentSettings.tap()
        XCTAssertTrue(app.staticTexts["Scout settings"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.webViews.firstMatch.exists, "Agent settings must open natively, not in a web sheet.")
        let choose = app.buttons["Choose specialists"]
        XCTAssertTrue(choose.waitForExistence(timeout: 5))
        capture("Agent settings")
        choose.tap()
        XCTAssertTrue(chef.waitForExistence(timeout: 5))
        chef.tap()
        app.buttons["Fitness coach"].tap()
        capture("Specialist chooser")
        app.buttons["Set up"].tap()
        XCTAssertTrue(app.buttons["Set up"].waitForNonExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Chef and Fitness coach"].waitForExistence(timeout: 5), "The agent should now be set up as both.")
        capture("Agent settings with two specialists")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(reply.waitForExistence(timeout: 8))
        app.buttons["Open Scout workspace"].tap()
        XCTAssertTrue(app.buttons["Close workspace"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.webViews.firstMatch.exists, "Workspace must open natively, not as a web page.")
        XCTAssertTrue(app.staticTexts["Instructions & memory"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Library"].exists)
        capture("Agent workspace")
        app.buttons["Library"].tap()
        XCTAssertTrue(app.staticTexts["Pages and documents"].waitForExistence(timeout: 5))
        app.buttons["Main workspace tab"].tap()
        app.staticTexts["Instructions & memory"].tap()
        XCTAssertTrue(app.staticTexts["Instructions"].waitForExistence(timeout: 8))
        capture("Agent workspace context")
        app.buttons["Close workspace"].tap()
        XCTAssertTrue(reply.waitForExistence(timeout: 8))

        // Rich Markdown and interactive HTML artifacts must render directly inside the main chat.
        openSidebar()
        app.buttons["ATLAS"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["FPV Gate Runner"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Open details"].exists, "Artifacts must render inline instead of opening a detail sheet.")
        let artifactText = app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] 'FPV GATE RUNNER READY'")).firstMatch
        XCTAssertTrue(artifactText.waitForExistence(timeout: 12), "Interactive HTML artifacts should render inline.")
        capture("Rich artifact")

        // Something that happens just after the app is left still reaches the owner.
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 8))
        try await Task.sleep(for: .seconds(3))
        let base = "https://127.0.0.1:\(port)/api/"
        try await post(base + "auth/login", ["passphrase": newPassphrase])
        try await post(base + "notifications/test", ["title": "Scout", "text": "Sent while the app was closed"])
        let banner = springboard.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS 'Sent while the app was closed'")).firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 10), "An alert should appear while the app is in the background.")
        capture("Background alert")
        app.activate()
        XCTAssertTrue(sidebar.waitForExistence(timeout: 8))
    }

    private func post(_ address: String, _ body: [String: String]) async throws {
        var request = URLRequest(url: try XCTUnwrap(URL(string: address)))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(address.components(separatedBy: "/api/")[0], forHTTPHeaderField: "Origin")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, String(decoding: data, as: UTF8.self))
    }
}
