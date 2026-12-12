@echo off
setlocal enabledelayedexpansion

rem List of processes to check - corrected trailing quote on castle.exe
set "processList=TMNT.exe yuzu.exe Goat2.exe Goat2-Win64-Shipping.exe hollow_knight.exe ItTakesTwo.exe MovingOut.exe mo2.exe Ryujinx.exe "Overcooked All You Can Eat.exe" Launcher.exe Sackboy.exe Sackboy-Win64-Shipping.exe Scarab.exe CosmicShake.exe yuzu_ea.exe yuzu_ea-cmd.exe yuzu-cmd.exe yuzu-room.exe Untitled.exe Pikuniku.exe HenryStickmin.exe Cuphead.exe "Rayman Legends.exe" "Tools Up Ultimate Edition.exe" PizzaTower.exe DeathSquared.exe Brokgame.exe CakeBash_Win64_Steam.exe "Boomerang Fu.exe" castle.exe DELTARUNE.exe UnrailedGame.exe BrokChristmas.exe "Duck Detective - The Ghost of Glamping.exe" "Duck Detective - The Secret Salami.exe" HogwartsLegacy.exe BlueysQuest.exe "Project biscuits.exe" "Dumb Ways to Build.exe" Unrailed2.exe"

echo Starting process check...

for %%P in (%processList%) do (
    rem Reset startTime variable for each process
    set "startTime="
    set "processName=%%P"
    
    rem Remove surrounding quotes if they exist from %%P (e.g. if process name has spaces)
    set "processName=!processName:"=!"

    rem Displaying process name for debugging
    echo Checking process: !processName!
    
    rem Retrieve the process start time using PowerShell with full "AM/PM" format
    rem %%~nP gets the name of the process without extension, e.g. "TMNT" from "TMNT.exe"
    for /f "usebackq tokens=*" %%A in (`powershell -command "(Get-Process -Name '%%~nP' -ErrorAction SilentlyContinue | Select-Object -First 1 StartTime | ForEach-Object { $_.StartTime.ToString('MM/dd/yyyy hh:mm:ss tt') } | Out-String).Trim()"`) do (
        
        rem Capture the start time from PowerShell output
        set "startTime=%%A"
        
        if defined startTime (
            echo Found process !processName! running with start time: !startTime!
            
            rem Extract the process start time components (date, clock, AM/PM)
            for /f "tokens=1,2,3 delims= " %%B in ("!startTime!") do (
                set "startDate=%%B"
                set "startClock=%%C"
                set "startAPM=%%D" 
            )

            rem Debugging: Display what startClock and startAPM contain
            echo Debug: Raw startClock is "!startClock!", Raw startAPM is "!startAPM!"

            rem Extract the time components (hour, minute, second) from startClock
            for /f "tokens=1-3 delims=:" %%D in ("!startClock!") do (
                set "startHourStr=%%D"
                set "startMinuteStr=%%E"
                set "startSecondStr=%%F" 
            )

            rem Get current hour and minute from the system in 24-hour format strings
            for /f "tokens=1-3 delims=: " %%i in ('powershell -command "Get-Date -Format \"HH mm ss\" | Out-String"') do (
                set "currentHourStr=%%i"
                set "currentMinuteStr=%%j"
                set "currentSecondStr=%%k"
            )
            
            rem Convert string time components to numbers, handling leading zeros
            rem The "1!VAR!-100" trick correctly converts "07" to 7, "12" to 12, etc.
            set /a "startHour=1!startHourStr!-100"
            set /a "startMinute=1!startMinuteStr!-100"
            set /a "currentHour=1!currentHourStr!-100"
            set /a "currentMinute=1!currentMinuteStr!-100"

            rem Properly convert startHour from 12-hour to 24-hour format
            if /i "!startAPM!"=="PM" (
                echo Debug: Detected PM, converting startHour.
                if !startHour! lss 12 set /a startHour+=12
            )
            if /i "!startAPM!"=="AM" (
                if !startHour! equ 12 set "startHour=0"  REM 12 AM is 00 hours
            )

            rem Displaying converted startHour and startMinute for debugging
            echo Debug: Process !processName! converted startHour=!startHour! startMinute=!startMinute!
            rem Display current time for debugging
            echo Debug: Current time is currentHour=!currentHour! currentMinute=!currentMinute!

            rem Calculate the elapsed time in minutes correctly
            set /a "startTotalMinutes=(!startHour! * 60) + !startMinute!"
            set /a "currentTotalMinutes=(!currentHour! * 60) + !currentMinute!"
            set /a "elapsedMinutes=!currentTotalMinutes! - !startTotalMinutes!"

            rem Handle cases where the elapsed time might be negative (crossed midnight)
            if !elapsedMinutes! lss 0 set /a "elapsedMinutes+=1440" REM 1440 = 24 * 60

            rem Display final calculated elapsed time for verification
            echo Debug: Process !processName! has been running for !elapsedMinutes! minutes.

            rem Action if running longer than threshold
            if !elapsedMinutes! geq 180 (
                echo Killing !processName! since it has been running for over 180 minutes.
                rem The /IM switch handles quotes correctly if !processName! contains spaces.
                taskkill /F /FI "USERNAME eq NickRemote" /IM "!processName!"
            ) else (
                echo Process !processName! has not been running for over 180 minutes.
            )
        ) else (
            echo Process !processName! is not currently running or could not retrieve start time.
        )
    )
)

rem Display message and wait before closing
echo The window will close in 60 seconds...
timeout /t 60 /nobreak >nul
endlocal