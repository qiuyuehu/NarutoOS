package narutoos.daily
{
    import flash.display.Sprite;

    public final class BrQuizRun extends QuizRun
    {
        public function BrQuizRun(owner:Sprite, finished:Function, progress:Function, trace:DailyTrace)
        {
            super(owner, finished, progress);
        }
    }
}
