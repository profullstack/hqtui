*> Which app is using the memory? One reading of a Linux machine.
*>
*> The kernel keeps its accounts as text, one field to a line, which is a
*> file COBOL can read. Each process is a Name line and up to three sizes;
*> this adds them up by name, sorts the totals, and writes one scene as the
*> same 80-column records as widgets.cbl.
*>
*>   cobc -x -free examples/memory.cbl -o build/memory
*>   grep -hsE '^(Mem(Total|Available)|Name|Rss(Anon|File|Shmem)):' \
*>     /proc/meminfo /proc/[0-9]*/status |
*>     ./build/memory | bun adapter/render.ts

IDENTIFICATION DIVISION.
PROGRAM-ID. HQTUI-MEMORY.

ENVIRONMENT DIVISION.
INPUT-OUTPUT SECTION.
FILE-CONTROL.
    SELECT KERNEL-FILE ASSIGN TO KEYBOARD
        ORGANIZATION IS LINE SEQUENTIAL.

DATA DIVISION.
FILE SECTION.
FD  KERNEL-FILE.
01  KERNEL-LINE        PIC X(200).

WORKING-STORAGE SECTION.
01  SCENE-RECORD.
    05  SR-VERB        PIC X(9)  VALUE SPACES.
    05  SR-KEY         PIC X(20) VALUE SPACES.
    05  SR-TEXT        PIC X(44) VALUE SPACES.
    05  SR-NUM         PIC X(7)  VALUE SPACES.

01  END-OF-FILE-FLAG   PIC X VALUE "N".
    88  END-OF-FILE    VALUE "Y".

*> A kernel line in two: "RssAnon:" and everything after it.
01  FIELD-NAME         PIC X(20).
01  FIELD-VALUE        PIC X(200).
01  FIELD-DIGITS       PIC X(18).
01  FIELD-KIB          PIC 9(12).
01  AFTER-COLON        PIC 9(3).

*> The machine, in KiB.
01  MACHINE.
    05  TOTAL-KIB      PIC 9(12) VALUE 0.
    05  FREE-KIB       PIC 9(12) VALUE 0.
    05  USED-KIB       PIC 9(12) VALUE 0.
    05  USED-PERCENT   PIC 9(3)  VALUE 0.
    05  USED-MILLE     PIC 9(4)  VALUE 0.
01  LEVEL-WORD         PIC X(11).

*> The process whose lines are being read. A kernel thread has a name and
*> no sizes, because it holds no memory of its own.
01  THIS-PROCESS.
    05  P-NAME         PIC X(15) VALUE SPACES.
    05  P-OWN          PIC 9(12) VALUE 0.
    05  P-FILE         PIC 9(12) VALUE 0.
    05  P-SHARED       PIC 9(12) VALUE 0.

*> Fifty workers of one database each map the same buffers, and each is
*> charged for all of them. So only what a process has to itself is added
*> up; of what it shares, the app counts its largest process's once.
01  APP-MAX            PIC 9(4) VALUE 4000.
01  APP-COUNT          PIC 9(4) VALUE 0.
01  APP-TABLE.
    05  APP-ENTRY OCCURS 1 TO 4000 TIMES DEPENDING ON APP-COUNT
        INDEXED BY APP-IX.
        10  APP-NAME   PIC X(15).
        10  APP-KIB    PIC 9(12).
        10  APP-OWN    PIC 9(12).
        10  APP-FILE   PIC 9(12).
        10  APP-SHARED PIC 9(12).
        10  APP-PROCS  PIC 9(6).

01  ROWS-MAX           PIC 9(2) VALUE 8.
01  I                  PIC 9(4).

*> Working space for writing numbers the way people say them.
01  SIZE-KIB           PIC 9(12).
01  SIZE-WHOLE         PIC 9(12).
01  SIZE-TENTHS        PIC 9(12)V9.
01  SIZE-UNIT          PIC X(3).
01  SIZE-TEXT          PIC X(12).
01  WHOLE-EDITED       PIC Z(11)9.
01  TENTHS-EDITED      PIC Z(11)9.9.
01  RATIO-EDITED       PIC 9.999.
01  SHARE-PERCENT      PIC 9(3).

PROCEDURE DIVISION.

MAIN-PARAGRAPH.
    OPEN INPUT KERNEL-FILE
    PERFORM UNTIL END-OF-FILE
        READ KERNEL-FILE
            AT END SET END-OF-FILE TO TRUE
            NOT AT END PERFORM TAKE-LINE
        END-READ
    END-PERFORM
    CLOSE KERNEL-FILE
*>  The last process has no name after it to say that it has ended.
    PERFORM CLOSE-PROCESS

    MOVE "memory" TO SR-KEY
    MOVE "WIDGET" TO SR-VERB
    PERFORM EMIT-RECORD
    IF TOTAL-KIB = 0 OR APP-COUNT = 0
        MOVE "TEXT" TO SR-VERB
        MOVE "Waiting for the first reading." TO SR-TEXT
        PERFORM EMIT-RECORD
    ELSE
        PERFORM TOTAL-APPS
        PERFORM TOTAL-MACHINE
        PERFORM SHOW-ANSWER
        PERFORM SHOW-MACHINE
        PERFORM SHOW-APPS
    END-IF
    STOP RUN.

*> Emits the current record and clears it, so a paragraph only sets the
*> fields it cares about.
EMIT-RECORD.
    DISPLAY SCENE-RECORD
    MOVE SPACES TO SCENE-RECORD.

*> ------------------------------------------------------------- reading

TAKE-LINE.
    MOVE SPACES TO FIELD-NAME
    MOVE SPACES TO FIELD-VALUE
    MOVE 1 TO AFTER-COLON
    UNSTRING KERNEL-LINE DELIMITED BY ":"
        INTO FIELD-NAME
        WITH POINTER AFTER-COLON
    END-UNSTRING
    IF AFTER-COLON < 200
        MOVE KERNEL-LINE(AFTER-COLON:) TO FIELD-VALUE
    END-IF
    INSPECT FIELD-VALUE REPLACING ALL X"09" BY SPACE

    EVALUATE FIELD-NAME
        WHEN "Name"
            PERFORM CLOSE-PROCESS
            MOVE FUNCTION TRIM(FIELD-VALUE) TO P-NAME
            PERFORM CLEAN-NAME
        WHEN "RssAnon"
            PERFORM READ-SIZE
            MOVE FIELD-KIB TO P-OWN
        WHEN "RssFile"
            PERFORM READ-SIZE
            MOVE FIELD-KIB TO P-FILE
        WHEN "RssShmem"
            PERFORM READ-SIZE
            MOVE FIELD-KIB TO P-SHARED
        WHEN "MemTotal"
            PERFORM READ-SIZE
            MOVE FIELD-KIB TO TOTAL-KIB
        WHEN "MemAvailable"
            PERFORM READ-SIZE
            MOVE FIELD-KIB TO FREE-KIB
    END-EVALUATE.

*> "   95634512 kB" to a number.
READ-SIZE.
    MOVE SPACES TO FIELD-DIGITS
    UNSTRING FUNCTION TRIM(FIELD-VALUE) DELIMITED BY SPACE
        INTO FIELD-DIGITS
    END-UNSTRING
    COMPUTE FIELD-KIB = FUNCTION NUMVAL(FIELD-DIGITS).

*> A program may call itself anything. A "|" would end a table cell early,
*> and a letter that is two bytes wide would put the two bridges' columns
*> in different places.
CLEAN-NAME.
    PERFORM VARYING I FROM 1 BY 1 UNTIL I > 15
        IF P-NAME(I:1) < SPACE OR P-NAME(I:1) > "~" OR P-NAME(I:1) = "|"
            MOVE "?" TO P-NAME(I:1)
        END-IF
    END-PERFORM
*>  Some names carry a version, "next-server (v16", which would split one
*>  program by release.
    INSPECT P-NAME REPLACING CHARACTERS BY SPACE AFTER INITIAL " ("
    INSPECT P-NAME REPLACING ALL " (" BY SPACES.

*> Add a finished process to its app.
CLOSE-PROCESS.
    IF P-OWN + P-FILE + P-SHARED > 0
        PERFORM FIND-APP
        ADD P-OWN TO APP-OWN(APP-IX)
        ADD 1 TO APP-PROCS(APP-IX)
        IF P-FILE > APP-FILE(APP-IX)
            MOVE P-FILE TO APP-FILE(APP-IX)
        END-IF
        IF P-SHARED > APP-SHARED(APP-IX)
            MOVE P-SHARED TO APP-SHARED(APP-IX)
        END-IF
    END-IF
    INITIALIZE THIS-PROCESS.

*> Leaves APP-IX on the app called P-NAME, making it if it is new.
FIND-APP.
    PERFORM VARYING APP-IX FROM 1 BY 1
        UNTIL APP-IX > APP-COUNT
        IF APP-NAME(APP-IX) = P-NAME
            EXIT PERFORM
        END-IF
    END-PERFORM
    IF APP-IX > APP-COUNT
        IF APP-COUNT = APP-MAX
            DISPLAY "more than " APP-MAX " different apps" UPON SYSERR
            STOP RUN RETURNING 1
        END-IF
        ADD 1 TO APP-COUNT
        SET APP-IX TO APP-COUNT
        INITIALIZE APP-ENTRY(APP-IX)
        MOVE P-NAME TO APP-NAME(APP-IX)
    END-IF.

*> ------------------------------------------------------------ totaling

*> Biggest first; a tie goes by name.
TOTAL-APPS.
    PERFORM VARYING APP-IX FROM 1 BY 1
        UNTIL APP-IX > APP-COUNT
        ADD APP-OWN(APP-IX) APP-FILE(APP-IX) APP-SHARED(APP-IX)
            GIVING APP-KIB(APP-IX)
    END-PERFORM
    SORT APP-ENTRY
        ON DESCENDING KEY APP-KIB
        ON ASCENDING KEY APP-NAME.

TOTAL-MACHINE.
    IF FREE-KIB < TOTAL-KIB
        SUBTRACT FREE-KIB FROM TOTAL-KIB GIVING USED-KIB
    END-IF
    COMPUTE USED-MILLE = USED-KIB * 1000 / TOTAL-KIB
    COMPUTE USED-PERCENT ROUNDED = USED-KIB * 100 / TOTAL-KIB
    EVALUATE TRUE
        WHEN USED-MILLE >= 940 MOVE "nearly full" TO LEVEL-WORD
        WHEN USED-MILLE >= 850 MOVE "tight"       TO LEVEL-WORD
        WHEN USED-MILLE >= 700 MOVE "filling up"  TO LEVEL-WORD
        WHEN OTHER             MOVE "roomy"       TO LEVEL-WORD
    END-EVALUATE.

*> ------------------------------------------------------------- showing

*> "firefox is the biggest at 5.2 GiB."
SHOW-ANSWER.
    MOVE APP-KIB(1) TO SIZE-KIB
    PERFORM SAY-SIZE
    MOVE "HEADING" TO SR-VERB
    STRING FUNCTION TRIM(APP-NAME(1)) DELIMITED BY SIZE
        " is the biggest at "         DELIMITED BY SIZE
        FUNCTION TRIM(SIZE-TEXT)      DELIMITED BY SIZE
        "."                           DELIMITED BY SIZE
        INTO SR-TEXT
    END-STRING
    PERFORM EMIT-RECORD.

*> "63% full, roomy   10.1 GiB of 16.0 GiB" and the same as a bar.
SHOW-MACHINE.
    MOVE "TEXT" TO SR-VERB
    MOVE USED-KIB TO SIZE-KIB
    PERFORM SAY-SIZE
    MOVE USED-PERCENT TO WHOLE-EDITED
    STRING FUNCTION TRIM(WHOLE-EDITED) DELIMITED BY SIZE
        "% full, "                     DELIMITED BY SIZE
        FUNCTION TRIM(LEVEL-WORD)      DELIMITED BY SIZE
        "   "                          DELIMITED BY SIZE
        FUNCTION TRIM(SIZE-TEXT)       DELIMITED BY SIZE
        " of "                         DELIMITED BY SIZE
        INTO SR-TEXT
    END-STRING
    MOVE TOTAL-KIB TO SIZE-KIB
    PERFORM SAY-SIZE
    MOVE FUNCTION CONCATENATE(FUNCTION TRIM(SR-TEXT) " "
        FUNCTION TRIM(SIZE-TEXT)) TO SR-TEXT
    PERFORM EMIT-RECORD

    MOVE "METER" TO SR-VERB
    MOVE "Memory" TO SR-KEY
    COMPUTE RATIO-EDITED = USED-MILLE / 1000
    MOVE RATIO-EDITED TO SR-NUM
    PERFORM EMIT-RECORD.

SHOW-APPS.
    MOVE "COLUMN" TO SR-VERB
    MOVE "App" TO SR-TEXT
    PERFORM EMIT-RECORD
    MOVE "COLUMN" TO SR-VERB
    MOVE "RIGHT" TO SR-KEY
    MOVE "Procs" TO SR-TEXT
    PERFORM EMIT-RECORD
    MOVE "COLUMN" TO SR-VERB
    MOVE "RIGHT" TO SR-KEY
    MOVE "Memory" TO SR-TEXT
    PERFORM EMIT-RECORD
    MOVE "COLUMN" TO SR-VERB
    MOVE "RIGHT" TO SR-KEY
    MOVE "Of it all" TO SR-TEXT
    PERFORM EMIT-RECORD

    PERFORM VARYING APP-IX FROM 1 BY 1
        UNTIL APP-IX > APP-COUNT OR APP-IX > ROWS-MAX
        PERFORM SHOW-APP
    END-PERFORM.

SHOW-APP.
    MOVE APP-KIB(APP-IX) TO SIZE-KIB
    PERFORM SAY-SIZE
    COMPUTE SHARE-PERCENT ROUNDED = APP-KIB(APP-IX) * 100 / TOTAL-KIB
    MOVE "ROW" TO SR-VERB
    MOVE APP-PROCS(APP-IX) TO WHOLE-EDITED
    STRING FUNCTION TRIM(APP-NAME(APP-IX)) DELIMITED BY SIZE
        "|"                                DELIMITED BY SIZE
        FUNCTION TRIM(WHOLE-EDITED)        DELIMITED BY SIZE
        "|"                                DELIMITED BY SIZE
        FUNCTION TRIM(SIZE-TEXT)           DELIMITED BY SIZE
        "|"                                DELIMITED BY SIZE
        INTO SR-TEXT
    END-STRING
    MOVE SHARE-PERCENT TO WHOLE-EDITED
    MOVE FUNCTION CONCATENATE(FUNCTION TRIM(SR-TEXT)
        FUNCTION TRIM(WHOLE-EDITED) "%") TO SR-TEXT
    PERFORM EMIT-RECORD.

*> SIZE-KIB in words, into SIZE-TEXT: "512 KiB", "312 MiB", "2.1 GiB".
*> Dividing into a whole number drops the remainder, so adding half of the
*> divisor first is what rounds.
SAY-SIZE.
    COMPUTE SIZE-WHOLE = (SIZE-KIB + 512) / 1024
    IF SIZE-KIB < 1024
        MOVE SIZE-KIB TO WHOLE-EDITED
        MOVE "KiB" TO SIZE-UNIT
    ELSE
        MOVE SIZE-WHOLE TO WHOLE-EDITED
        MOVE "MiB" TO SIZE-UNIT
    END-IF
    MOVE SPACES TO SIZE-TEXT
    IF SIZE-WHOLE < 1024
        STRING FUNCTION TRIM(WHOLE-EDITED) " " SIZE-UNIT
            DELIMITED BY SIZE INTO SIZE-TEXT
        END-STRING
    ELSE
        COMPUTE SIZE-TENTHS ROUNDED = SIZE-KIB / 1048576
        MOVE "GiB" TO SIZE-UNIT
        IF SIZE-TENTHS >= 1024
            COMPUTE SIZE-TENTHS ROUNDED = SIZE-KIB / 1073741824
            MOVE "TiB" TO SIZE-UNIT
        END-IF
        MOVE SIZE-TENTHS TO TENTHS-EDITED
        STRING FUNCTION TRIM(TENTHS-EDITED) " " SIZE-UNIT
            DELIMITED BY SIZE INTO SIZE-TEXT
        END-STRING
    END-IF.
