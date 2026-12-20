Feature: A task's icon on its row, and Settings › Folders & icons (hwt)
  As someone reading Event Inbox workers' threads by what each one is about
  I want a worker's row to show its task's icon, and a place to choose what rows show
  So a Make failure and a Fillout one look different before I open either

  # Our fork's, not Mike's (docs/hwt-task-icons.md). The mock runner answers
  # the icon calls with the real runner's code (mock-runner/hwt-icons.mjs).
  #
  # The steps read a sidebar row's `taskIcon` and `settingsWindow.foldersIcons`
  # from the app's automation dump (steps/hwt-folders-icons.steps.ts).
  #
  # @windows-pending @linux-pending: these pass on a Mac (the Mac mini, 20 Dec
  # 2026) and haven't been tried on Windows or Linux. The app is only used on
  # Macs here, and a task icon's picture is looked for under $HOME
  # (hwt_task_icons.rs icons_dir), which a Windows run may not set.

  Background:
    Given the app is connected to a runner with the demo threads

  @hwt.sidebar.taskicon @windows-pending @linux-pending
  Scenario: A thread with a task icon shows it in its tile, and one without keeps its own
    Given the thread "Make uploads resume after a crash" has the task icon "make"
    Then the row "Make uploads resume after a crash" shows the task icon "make"
    And the row "Morning brief" shows no task icon
    And the row "Morning brief" has the tile "folder"

  @hwt.sidebar.taskicon @windows-pending @linux-pending
  Scenario: A key the library hasn't got leaves the row's own tile
    Given the thread "Make uploads resume after a crash" has the task icon "not-in-library"
    Then the row "Make uploads resume after a crash" shows no task icon
    And the row "Make uploads resume after a crash" has the tile "P"

  @hwt.settings.icons @windows-pending @linux-pending
  Scenario: The tab shows what rows show, the folder icons and the library, as the runner has them
    When I open Settings on "folders-icons"
    Then Folders & icons says rows show "Task icons (folder icon if none)"
    And Folders & icons lists the folder "/home/harry/event-inbox-worker" as "event-inbox"
    And Folders & icons lists the folder "/home/harry/event-inbox-worker-magpie" as "event-inbox"
    And Folders & icons has "fillout" titled "Fillout" in its library
    And the Folders & icons box holds the runner's settings
    And Folders & icons doesn't say it's showing the built-in icons

  # The runner answers slowly, so the row has to change before it does.
  @hwt.settings.icons @windows-pending @linux-pending
  Scenario: Folder icons only changes the rows before the runner answers, and the runner keeps it
    Given the thread "Make uploads resume after a crash" has the task icon "make"
    And the runner takes 3 seconds to save icons
    When I open Settings on "folders-icons"
    Then the row "Make uploads resume after a crash" shows the task icon "make"
    When I press "Rows show Folder icons only" in Settings
    Then the row "Make uploads resume after a crash" shows no task icon while the save is on its way
    And Folders & icons says "Saved."
    And the row "Make uploads resume after a crash" shows no task icon
    And Folders & icons says rows show "Folder icons only"
    And the runner's icon settings show folder icons only
    When I press "Rows show Task icons" in Settings
    Then the row "Make uploads resume after a crash" shows the task icon "make"

  @hwt.settings.icons @windows-pending @linux-pending
  Scenario: A save the runner refuses is put back, saying why
    Given the thread "Make uploads resume after a crash" has the task icon "make"
    And the runner refuses to save icons, saying "The runner is busy."
    When I open Settings on "folders-icons"
    And I press "Rows show Folder icons only" in Settings
    Then Folders & icons says "Couldn't save, so it's back as it was: The runner is busy."
    And Folders & icons says rows show "Task icons (folder icon if none)"
    And the row "Make uploads resume after a crash" shows the task icon "make"
    And the runner's icon settings show task icons

  @hwt.settings.icons @windows-pending @linux-pending
  Scenario: While a save is on its way, nothing else can be sent
    Given the runner takes 3 seconds to save icons
    When I open Settings on "folders-icons"
    And I press "Rows show Folder icons only" in Settings
    Then in Folders & icons "Folder icons only" spins, saying "Saving to the runner"
    And in Folders & icons "Task icons" and "Save" are greyed out, saying "Wait for the save on its way to finish"
    And Folders & icons says "Saved."
    And in Folders & icons "Save" can be pressed again

  @hwt.settings.icons @windows-pending @linux-pending
  Scenario: The box fills again when the runner's settings change, unless it holds edits not saved
    When I open Settings on "folders-icons"
    And someone else saves icon settings that show folder icons only
    Then the Folders & icons box shows folder icons only
    When I press "Put the default icons back in the box (Save to keep them)" in Settings
    Then the Folders & icons box holds the defaults
    When someone else saves icon settings with the folder fallback "folder"
    Then Folders & icons says the folder fallback is "folder"
    And I wait a moment
    And the Folders & icons box still holds the defaults

  @hwt.settings.icons @windows-pending @linux-pending
  Scenario: Reset to defaults puts them in the box, and Save keeps them
    Given someone else saves icon settings that show folder icons only
    When I open Settings on "folders-icons"
    And I press "Put the default icons back in the box (Save to keep them)" in Settings
    Then the Folders & icons box holds the defaults
    And Folders & icons says rows show "Folder icons only"
    When I press "Save these icons to the runner" in Settings
    Then Folders & icons says "Saved."
    And Folders & icons says rows show "Task icons (folder icon if none)"
    And the runner's icon settings are the defaults
