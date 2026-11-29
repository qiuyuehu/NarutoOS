package narutoos.daily
{
    import flash.display.Sprite;

    public final class CnQuizRun extends QuizRun
    {
        public function CnQuizRun(owner:Sprite, finished:Function, progress:Function, trace:DailyTrace)
        {
            super(owner, finished, progress);
        }
    }
}
