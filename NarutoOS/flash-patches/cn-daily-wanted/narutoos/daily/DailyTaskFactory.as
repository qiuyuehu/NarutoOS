package narutoos.daily
{
    import flash.display.Sprite;

    /** Fixes the game region when the assistant is installed, before any task starts. */
    public final class DailyTaskFactory
    {
        private var brazil:Boolean;
        private var owner:Sprite;
        private var windowProgress:Object;
        private var round:uint;

        public function DailyTaskFactory(brazil:Boolean, owner:Sprite, windowProgress:Object)
        {
            this.brazil = brazil;
            this.owner = owner;
            this.windowProgress = windowProgress;
        }

        public function beginRound():void
        {
            round = DailyTrace.nextRound();
        }

        public function create(id:String, done:Function, progress:Function,
                               grade:int = 0, handleActiveS:Boolean = false):IDailyTask
        {
            var trace:DailyTrace = new DailyTrace(brazil ? "br" : "cn", id, round);
            if (id == "quiz")
                return brazil ? new BrQuizRun(owner, done, progress, trace) :
                    new CnQuizRun(owner, done, progress, trace);
            if (id == "strong")
                return brazil ? new BrStrongRun(owner, done, progress, windowProgress, 60000, trace) :
                    new CnStrongRun(owner, done, progress, windowProgress, 60000, trace);
            if (id == "wanted")
                return brazil ? new BrWantedRun(owner, done, progress, trace) :
                    new CnWantedRun(owner, done, progress, trace);
            if (id == "escort" || id == "escortS")
                return brazil ? new BrEscortTask(owner, done, progress, grade, windowProgress, handleActiveS, trace) :
                    new CnEscortTask(owner, done, progress, grade, windowProgress, handleActiveS, trace);
            throw new ArgumentError("不是分服日常任务 " + id);
        }
    }
}
